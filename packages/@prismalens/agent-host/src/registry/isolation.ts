// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Isolation: the agent's own switches that keep a launch from running the user's and the
 * repo's hooks, plugins and MCP servers (#1180 §2 R1, §3.4). Pure: the caller hands in the
 * file reader, so the browser-safe registry can hold the values.
 */
import { isJsonObject, type JsonObject, mergeConfigPatch } from "./levels.js";

export interface IsolationContext {
	/** MCP server names found in the agent's config files (§3.1); each is turned off by name. */
	mcp: readonly string[];
	/** PrismaLens's own MCP server names on this launch (the gateway, the shared set); they stay on. */
	ours: readonly string[];
	/** The planned env so far, before this isolation. */
	env: Readonly<Record<string, string>>;
	/** Absolute path of `rel` inside the run folder, where `files` are written. */
	runPath: (rel: string) => string;
	platform: string;
	/** The OS user profile, where `~` config lives. */
	home: string;
	/** A file's text, null when it does not exist; throws when it exists but cannot be read. */
	read: (path: string) => string | null;
	/** The agent CLI's version, when the caller read it; null when it could not. */
	version?: string | null;
	/** The keys under `key` in each of these session-folder JSON files; none without a folder. */
	repoKeys?: (files: readonly string[], key: string) => string[];
}

export interface Isolation {
	/** A reason this launch cannot be isolated this time, else null. */
	unavailable?: (ctx: IsolationContext) => string | null;
	/** It reads `ctx.version`, so the caller reads the agent CLI's version first. */
	versioned?: true;
	/** Its switches hold at `session/new` but not once a turn starts, so it isolates checks only. */
	holdsThroughTurn?: false;
	/** Deep-merged into the `session/new` `_meta`. */
	meta?: (ctx: IsolationContext) => Record<string, unknown>;
	env?: (ctx: IsolationContext) => Record<string, string>;
	/** Appended to the launch's argv. */
	args?: (ctx: IsolationContext) => string[];
	/** Deep-merged into the JSON object held by the env var `key`. */
	config?: { key: string; patch: (ctx: IsolationContext) => JsonObject };
	/** Run-folder relative path to content. */
	files?: (ctx: IsolationContext) => Record<string, string>;
}

/** An MCP server in the agent's own config that points at PrismaLens's address for outside apps. */
export interface OutsideEntry {
	name: string;
	/** As the config writes it. */
	url: string;
	/** Another of the agent's config files gives this name to a different server. */
	shared: boolean;
}

/** What one isolation adds to a launch, or why it cannot. */
export type IsolationLayer =
	| {
			meta: Record<string, unknown>;
			env: Record<string, string>;
			args: string[];
			config: Record<string, JsonObject>;
			files: Record<string, string>;
	  }
	| { unavailable: string };

export function resolveIsolation(
	isolations: readonly Isolation[],
	ctx: IsolationContext,
): IsolationLayer {
	const out = {
		meta: {} as JsonObject,
		env: {} as Record<string, string>,
		args: [] as string[],
		config: {} as Record<string, JsonObject>,
		files: {} as Record<string, string>,
	};
	for (const iso of isolations) {
		const reason = iso.unavailable?.(ctx) ?? null;
		if (reason) return { unavailable: reason };
		if (iso.meta)
			out.meta = mergeConfigPatch(out.meta, iso.meta(ctx) as JsonObject);
		Object.assign(out.env, iso.env?.(ctx) ?? {});
		out.args.push(...(iso.args?.(ctx) ?? []));
		if (iso.config) {
			const { key, patch } = iso.config;
			out.config[key] = mergeConfigPatch(out.config[key] ?? {}, patch(ctx));
		}
		Object.assign(out.files, iso.files?.(ctx) ?? {});
	}
	return out;
}

export interface IsolatablePlan {
	env: Record<string, string>;
	args: string[];
	sessionMeta?: Record<string, unknown>;
}

/** `plan` with `layer` merged in: meta and JSON env values deep, plain env values replaced. */
export function mergeIsolation<P extends IsolatablePlan>(
	plan: P,
	layer: Exclude<IsolationLayer, { unavailable: string }>,
): P {
	const env = { ...plan.env, ...layer.env };
	for (const [key, patch] of Object.entries(layer.config)) {
		const raw = env[key]?.trim();
		let base: JsonObject = {};
		if (raw) {
			const parsed: unknown = JSON.parse(raw);
			if (!isJsonObject(parsed))
				throw new Error(`${key} must hold a JSON object to isolate the launch`);
			base = parsed;
		}
		env[key] = JSON.stringify(mergeConfigPatch(base, patch));
	}
	const meta = Object.keys(layer.meta).length
		? mergeConfigPatch(
				(plan.sessionMeta ?? {}) as JsonObject,
				layer.meta as JsonObject,
			)
		: plan.sessionMeta;
	return {
		...plan,
		env,
		args: [...plan.args, ...layer.args],
		...(meta ? { sessionMeta: meta } : {}),
	};
}

// ---------------------------------------------------------------- Claude Code

/** Claude Code's managed (policy) folder per platform, as its CLI 2.1.331 resolves it. */
export function claudeManagedDir(platform: string): string {
	if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
	if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
	return "/etc/claude-code";
}

function joinFor(platform: string, dir: string, name: string): string {
	return `${dir}${platform === "win32" ? "\\" : "/"}${name}`;
}

/** A `managed-mcp.json` Claude reads as one: JSON whose `mcpServers` is an object. */
export function claudeManagedMcpParses(ctx: IsolationContext): boolean {
	try {
		const text = ctx.read(
			joinFor(ctx.platform, claudeManagedDir(ctx.platform), "managed-mcp.json"),
		);
		if (text === null) return false;
		const parsed: unknown = JSON.parse(text);
		return isJsonObject(parsed) && isJsonObject(parsed.mcpServers);
	} catch {
		return false;
	}
}

/**
 * The options a check adds for Claude Code. Under `strictMcpConfig` Claude exits at start when
 * a managed MCP file applies, and that file already decides which servers run.
 */
export function claudeCheckOptions(ctx: IsolationContext): JsonObject {
	return {
		...(claudeManagedMcpParses(ctx) ? {} : { strictMcpConfig: true }),
		settings: { disableAllHooks: true },
	};
}

/** claude.ai connectors come from the account, not a config file. */
export const CLAUDE_CHECK_ENV = {
	ENABLE_CLAUDEAI_MCP_SERVERS: "false",
} as const;

export const claudeProbeIsolation: Isolation = {
	meta: (ctx) => ({ claudeCode: { options: claudeCheckOptions(ctx) } }),
	env: () => ({ ...CLAUDE_CHECK_ENV }),
};

/** Claude settings keys that sign in (settings reference, CLI 2.1.331). */
export const CLAUDE_SIGN_IN_SETTINGS = [
	"apiKeyHelper",
	"awsAuthRefresh",
	"awsCredentialExport",
	"gcpAuthRefresh",
] as const;

/** `env` entries in Claude settings that pick a provider, key or route. */
const CLAUDE_SIGN_IN_ENV =
	/^(ANTHROPIC_|AWS_|CLAUDE_CODE_USE_|GOOGLE_|VERTEX_|CLOUD_ML_)/i;

/** The user's Claude `settings.json` carries a sign-in input the clean profile would drop. */
export function claudeUserSettingsSignIn(ctx: IsolationContext): boolean {
	const dir =
		ctx.env.CLAUDE_CONFIG_DIR || joinFor(ctx.platform, ctx.home, ".claude");
	let parsed: unknown;
	try {
		const text = ctx.read(joinFor(ctx.platform, dir, "settings.json"));
		if (text === null) return false;
		parsed = JSON.parse(text);
	} catch {
		return true;
	}
	if (!isJsonObject(parsed)) return true;
	if (CLAUDE_SIGN_IN_SETTINGS.some((k) => parsed[k] !== undefined)) return true;
	const env = parsed.env;
	return (
		isJsonObject(env) &&
		Object.keys(env).some((k) => CLAUDE_SIGN_IN_ENV.test(k))
	);
}

/**
 * User settings unread, hooks and plugins off, only PrismaLens's MCP servers. `--safe-mode`
 * is not used: in 2.1.331 it also drops the servers PrismaLens passes over ACP.
 */
export const claudeCleanIsolation: Isolation = {
	unavailable: (ctx) =>
		claudeUserSettingsSignIn(ctx) ? "Your Claude settings carry sign-in" : null,
	meta: (ctx) => ({
		claudeCode: {
			options: {
				settingSources: ["project", "local"],
				...(claudeManagedMcpParses(ctx) ? {} : { strictMcpConfig: true }),
				settings: {
					disableAllHooks: true,
					// Flag settings outrank project and local, so this turns off what those enable.
					enabledPlugins: Object.fromEntries(
						(
							ctx.repoKeys?.(
								[".claude/settings.json", ".claude/settings.local.json"],
								"enabledPlugins",
							) ?? []
						).map((k) => [k, false]),
					),
				},
			},
		},
	}),
	env: () => ({ ...CLAUDE_CHECK_ENV }),
};

/** Adds to the person's own denied servers, and matches by whole address, so no other server is touched. */
export const claudeLeaveOut = (
	entries: readonly OutsideEntry[],
): Isolation => ({
	meta: () => ({
		claudeCode: {
			options: {
				settings: {
					deniedMcpServers: [...new Set(entries.map((e) => e.url))].map(
						(serverUrl) => ({ serverUrl }),
					),
				},
			},
		},
	}),
});

// ---------------------------------------------------------------- Codex

/** Hooks, plugins (and the MCP servers their manifests declare) and each named server off. */
export function codexCheckConfig(mcp: readonly string[]): JsonObject {
	return {
		features: { hooks: false, plugins: false },
		...(mcp.length
			? {
					mcp_servers: Object.fromEntries(
						mcp.map((n) => [n, { enabled: false }]),
					),
				}
			: {}),
	};
}

/**
 * One `-c mcp_servers={...}` turning each server off, keyed by its literal name: Codex 0.171.0
 * splits a dotted `-c` key on every dot, even quoted, so `docs.v2` needs an inline table.
 */
export function codexMcpOffArgs(mcp: readonly string[]): string[] {
	if (!mcp.length) return [];
	const off = mcp.map((n) => `${JSON.stringify(n)}={enabled=false}`);
	return ["-c", `mcp_servers={${off.join(",")}}`];
}

/** `codexCheckConfig` as `-c key=value` pairs for a Codex CLI started directly. */
export function codexConfigArgs(mcp: readonly string[]): string[] {
	return [
		"-c",
		"features.hooks=false",
		"-c",
		"features.plugins=false",
		...codexMcpOffArgs(mcp),
	];
}

/** codex-acp reads its config overrides from this env var, not `-c`. */
export const CODEX_CONFIG_ENV = "CODEX_CONFIG";

/**
 * Codex 0.171.0 (codex-acp 2.8.0) honours it at `session/new`, then starts the user's, the repo's
 * and plugins' MCP servers at the first turn anyway (matrix row, #1180): checks only, no clean profile.
 */
export const codexProbeIsolation: Isolation = {
	config: { key: CODEX_CONFIG_ENV, patch: (ctx) => codexCheckConfig(ctx.mcp) },
	holdsThroughTurn: false,
};

/**
 * Off by name, the only way Codex has, so a name another server shares stays on. The address goes
 * along: Codex 0.171.0 fails the thread on an entry with none, as from a project it doesn't trust.
 */
export const codexLeaveOut = (entries: readonly OutsideEntry[]): Isolation => ({
	// codex-acp 2.8.0 drops a session's server when the config has its name; with this, the session's wins.
	env: (ctx): Record<string, string> =>
		entries.some((e) => !e.shared && ctx.ours.includes(e.name))
			? { DISABLE_MCP_CONFIG_FILTERING: "true" }
			: {},
	config: {
		key: CODEX_CONFIG_ENV,
		patch: (ctx) => {
			const off = entries.filter(
				(e) => !e.shared && !ctx.ours.includes(e.name),
			);
			if (!off.length) return {};
			return {
				mcp_servers: Object.fromEntries(
					off.map(({ name, url }) => [name, { url, enabled: false }]),
				),
			};
		},
	},
});

// ---------------------------------------------------------------- OpenCode

/**
 * `OPENCODE_PURE` empties the external plugin list in 1.19.6 and is gone in 2.4.1. In 1.19.6 it holds
 * at `session/new`, but plugins load at the first turn anyway (matrix row, #1180): checks only.
 */
export function opencodeHonoursPure(
	version: string | null | undefined,
): boolean {
	const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
	if (!m) return false;
	const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
	return maj === 1 && (min > 19 || (min === 19 && pat >= 6));
}

const opencodeMcpOff = (mcp: readonly string[]): JsonObject =>
	mcp.length
		? { mcp: Object.fromEntries(mcp.map((n) => [n, { enabled: false }])) }
		: {};

export const opencodeProbeIsolation: Isolation = {
	versioned: true,
	holdsThroughTurn: false,
	unavailable: (ctx) =>
		opencodeHonoursPure(ctx.version)
			? null
			: `OpenCode ${ctx.version ?? "of unknown version"} has no switch for its plugins`,
	env: () => ({ OPENCODE_PURE: "1" }),
	config: {
		key: "OPENCODE_CONFIG_CONTENT",
		patch: (ctx) => opencodeMcpOff(ctx.mcp),
	},
};
