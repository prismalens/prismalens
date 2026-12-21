// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The agent's own permission default, read from the user's settings file
 * (#673 w21 ruling 2026-10-10). Files only: managed, MDM and in-memory values
 * are not seen, and every answer names the file it read. Never throws.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ConfigLayer } from "@prismalens/agent-host";
import {
	type AccessLevel,
	type HarnessId,
	mergeConfigPatch,
} from "@prismalens/config/harness";
import type { LocalDefault } from "@prismalens/contracts/schemas";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import {
	CLAUDE_MANAGED_DIR,
	claudeManagedFiles,
	claudeSettingAt,
} from "./sandbox-check.js";

export interface LocalDefaultOptions {
	platform?: NodeJS.Platform;
	/** Claude Code's managed-settings directory; this platform's by default. */
	claudeManagedDir?: string | null;
	/** A file that could not be parsed, for the host's debug log. */
	onDebug?: (message: string) => void;
}

type Permission = LocalDefault["permission"];
const NONE: LocalDefault = { permission: null };

/** `~/x` for a path under the home directory, so the line reads as the user wrote it. */
export function shown(path: string, home: string): string {
	const isWin = process.platform === "win32";
	const norm = (s: string) => (isWin ? s.replaceAll("\\", "/") : s);
	const normPath = norm(path);
	const normHome = norm(home).replace(/\/+$/, "");
	const cmpPath = isWin ? normPath.toLowerCase() : normPath;
	const cmpHome = isWin ? normHome.toLowerCase() : normHome;
	if (cmpPath === cmpHome) return "~";
	if (cmpPath.startsWith(`${cmpHome}/`)) {
		return `~${normPath.slice(normHome.length)}`;
	}
	return path;
}

function readText(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

/** JSON with comments; null when absent or unparseable. */
export function readJsonc(
	path: string,
	onDebug?: (m: string) => void,
): Record<string, unknown> | null {
	const text = readText(path);
	if (text === null) return null;
	const errors: ParseError[] = [];
	const value: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
	if (errors.length || !value || typeof value !== "object") {
		onDebug?.(`could not parse ${path}`);
		return null;
	}
	return value as Record<string, unknown>;
}

function at(obj: unknown, ...path: string[]): unknown {
	let value = obj;
	for (const key of path)
		value =
			value && typeof value === "object"
				? (value as Record<string, unknown>)[key]
				: undefined;
	return value;
}

/** Claude Code and the adapter accept these spellings of a mode (claude-agent-acp 0.81.1 modes.js). */
const CLAUDE_ALIASES: Record<string, string> = {
	manual: "default",
	default: "default",
	acceptedits: "acceptEdits",
	auto: "auto",
	bypass: "bypassPermissions",
	bypasspermissions: "bypassPermissions",
	plan: "plan",
	dontask: "dontAsk",
};

const CLAUDE_LEVEL: Record<string, AccessLevel> = {
	default: "supervised",
	acceptEdits: "auto-edits",
	auto: "auto",
	bypassPermissions: "full-access",
};

function claude(
	env: NodeJS.ProcessEnv,
	home: string,
	opts: LocalDefaultOptions,
): LocalDefault {
	const managedDir =
		opts.claudeManagedDir !== undefined
			? opts.claudeManagedDir
			: (CLAUDE_MANAGED_DIR[opts.platform ?? process.platform] ?? null);
	const user = join(
		env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"),
		"settings.json",
	);
	const isString = (v: unknown) => typeof v === "string";
	const key = ["permissions", "defaultMode"];
	const found =
		claudeSettingAt(claudeManagedFiles(managedDir), key, isString) ??
		claudeSettingAt([user], key, isString);
	if (!found) return NONE;
	const value = found.value as string;
	const file = shown(found.file, home);
	const id = CLAUDE_ALIASES[value.toLowerCase()];
	return {
		permission: { level: (id && CLAUDE_LEVEL[id]) || null, file, value },
	};
}

const CODEX_LEVEL: Record<string, AccessLevel> = {
	"read-only": "supervised",
	"workspace-write": "auto-edits",
	"danger-full-access": "full-access",
};

function codex(
	env: NodeJS.ProcessEnv,
	home: string,
	onDebug?: (m: string) => void,
): LocalDefault {
	const path = join(env.CODEX_HOME ?? join(home, ".codex"), "config.toml");
	const text = readText(path);
	if (text === null) return NONE;
	let config: Record<string, unknown>;
	try {
		config = parseToml(text) as Record<string, unknown>;
	} catch {
		onDebug?.(`could not parse ${path}`);
		return NONE;
	}
	const profileName = config.profile;
	const profile =
		typeof profileName === "string"
			? at(config, "profiles", profileName)
			: undefined;
	const pick = (k: string): string | undefined => {
		const v = at(profile, k) ?? config[k];
		return typeof v === "string" ? v : undefined;
	};
	const sandbox = pick("sandbox_mode");
	if (!sandbox) return NONE;
	const approval = pick("approval_policy");
	const asks = approval === undefined || approval === "on-request";
	const permission: Permission = {
		level: asks ? (CODEX_LEVEL[sandbox] ?? null) : null,
		file: shown(path, home),
		value: approval ? `${sandbox}, ${approval}` : sandbox,
	};
	return { permission };
}

/** What the user's own settings file names for `harness`'s permission level; OpenCode's is not read. */
export function localDefault(
	harness: HarnessId,
	env: NodeJS.ProcessEnv = process.env,
	opts: LocalDefaultOptions = {},
): LocalDefault {
	const home = env.HOME ?? homedir();
	try {
		switch (harness) {
			case "claude-code":
				return claude(env, home, opts);
			case "codex":
				return codex(env, home, opts.onDebug);
			default:
				return NONE;
		}
	} catch (err) {
		opts.onDebug?.(
			`local default for ${harness}: ${err instanceof Error ? err.message : String(err)}`,
		);
		return NONE;
	}
}

/**
 * OpenCode's global config as it merges it (opencode 1.18.30 config.ts loadGlobal):
 * config.json, opencode.json, then opencode.jsonc under $XDG_CONFIG_HOME/opencode. Never throws.
 */
export function opencodeUserConfig(
	env: NodeJS.ProcessEnv = process.env,
	onDebug?: (message: string) => void,
): Record<string, unknown> {
	const home = env.HOME ?? homedir();
	const dir = join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode");
	let merged: Record<string, unknown> = {};
	for (const file of ["config.json", "opencode.json", "opencode.jsonc"]) {
		const config = readJsonc(join(dir, file), onDebug);
		if (config) merged = mergeConfigPatch(merged, config);
	}
	return merged;
}

/**
 * Every config file OpenCode 1.19.6 merges for a session in `cwd`, in its order (config.ts
 * loadInstanceState). A remote or managed config is not read. Never throws.
 */
export function opencodeConfigLayers(
	env: NodeJS.ProcessEnv,
	cwd: string,
	onDebug?: (message: string) => void,
): ConfigLayer[] {
	const start = resolve(cwd);
	// From the session's folder up to its checkout's root, or the drive's outside one.
	const up = [start];
	for (let dir = start; !existsSync(join(dir, ".git")); ) {
		const parent = dirname(dir);
		if (parent === dir) break;
		up.push(parent);
		dir = parent;
	}
	const project = !/^(1|true)$/i.test(
		env.OPENCODE_DISABLE_PROJECT_CONFIG ?? "",
	);
	const pair = (dir: string) => [
		join(dir, "opencode.json"),
		join(dir, "opencode.jsonc"),
	];
	const yours = pair(join(env.HOME ?? homedir(), ".opencode"));
	const inProject = project
		? [
				...[...up].reverse().flatMap(pair),
				...up.flatMap((dir) => pair(join(dir, ".opencode"))),
			]
		: [];
	const files = [
		...(env.OPENCODE_CONFIG ? [resolve(start, env.OPENCODE_CONFIG)] : []),
		...inProject,
		...yours,
		...(env.OPENCODE_CONFIG_DIR
			? pair(resolve(start, env.OPENCODE_CONFIG_DIR))
			: []),
	];
	return [
		{ config: opencodeUserConfig(env, onDebug) },
		// A file listed twice merges twice, as OpenCode does.
		...files.flatMap((file) => {
			const config = readJsonc(file, onDebug);
			// Outside a checkout the walk up can pass the user's own ~/.opencode.
			const own = !inProject.includes(file) || yours.includes(file);
			return config ? [{ config, project: !own }] : [];
		}),
	];
}
