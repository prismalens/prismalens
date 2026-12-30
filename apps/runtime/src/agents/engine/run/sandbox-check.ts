// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { killProcessTree } from "@prismalens/agent-host";
import {
	type HarnessId,
	runsInSandbox,
	type SandboxCheck,
} from "@prismalens/wire/config/harness";
import { resolveOnPath } from "../../../host/config/harness-selection.js";
import { rmSync } from "../../../host/config/held-files.js";
import { homeTree } from "../../../host/config/index.js";
/**
 * Does this machine run the agent in its own OS sandbox, per mode (#673 w51)?
 * The agent's own mode decides what it asks and the run's level answers it
 * (#673 w21); only a sandbox the agent itself enforces holds without a person.
 * `enforced` comes from a local probe, never a mode name.
 */
import * as clock from "../clock.js";

export type SandboxChecks = Record<string, SandboxCheck>;

export const SANDBOX_PROBE_TIMEOUT_MS = 5_000;
const MARKER = "pl-sandbox-ran";

export interface ProbeOutput {
	stdout: string;
	stderr: string;
	timedOut: boolean;
	/** The spawn error, when the command never ran. */
	error?: string;
}

export type ProbeRunner = (
	command: string,
	args: string[],
	opts: { cwd: string; env: Record<string, string>; timeoutMs: number },
) => Promise<ProbeOutput>;

/** The Codex binary codex-acp runs: its bundled `@openai/codex`, else `codex` on PATH as a stand-in. */
export interface CodexCommand {
	command: string;
	args: string[];
	standIn: boolean;
	/** What the command itself needs, over the run's env. */
	env?: Record<string, string>;
}

export interface SandboxCheckOptions {
	companionPath?: string;
	/** The env a run hands the agent (its launch plan's); the probe sees the same HOME and CODEX_HOME. */
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	run?: ProbeRunner;
	locateCodex?: () => CodexCommand | null;
	/** Claude Code's managed-settings directory; defaults to this platform's. */
	claudeManagedDir?: string | null;
	/** The user's Claude Code settings file; defaults to `$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`. */
	claudeUserSettings?: string | null;
	platform?: NodeJS.Platform;
}

const runProbe: ProbeRunner = (command, args, { cwd, env, timeoutMs }) =>
	new Promise((resolve) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let settled = false;
		const done = (error?: string): void => {
			if (settled) return;
			settled = true;
			clock.clearTimeout(timer);
			resolve({ stdout, stderr, timedOut, ...(error ? { error } : {}) });
		};
		const child = spawn(command, args, {
			windowsHide: true,
			cwd,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
		});
		const timer = clock.setTimeout(() => {
			timedOut = true;
			killProcessTree(child, "SIGKILL");
		}, timeoutMs);
		child.stdout.on("data", (c: Buffer) => {
			stdout += c.toString();
		});
		child.stderr.on("data", (c: Buffer) => {
			stderr += c.toString();
		});
		child.on("error", (err) => done(err.message));
		child.on("close", () => done());
	});

export function locateCodex(
	path = process.env.PATH ?? "",
): CodexCommand | null {
	const acp = resolveOnPath("codex-acp", path);
	if (acp) {
		try {
			let dir = dirname(realpathSync(acp));
			for (let i = 0; i < 6; i++, dir = dirname(dir)) {
				const pkg = join(dir, "package.json");
				if (!existsSync(pkg)) continue;
				const { name } = JSON.parse(readFileSync(pkg, "utf8")) as {
					name?: string;
				};
				if (name !== "@agentclientprotocol/codex-acp") continue;
				// Without a selected companion, codex-acp runs its own dependency with Node.
				const js = createRequire(pkg).resolve("@openai/codex/bin/codex.js");
				return {
					command: process.execPath,
					args: [js],
					standIn: false,
					// The desktop app's own binary runs as Node only when told to.
					...(process.versions.electron
						? { env: { ELECTRON_RUN_AS_NODE: "1" } }
						: {}),
				};
			}
		} catch {
			// No bundled codex to find: fall back to PATH.
		}
	}
	const codex = resolveOnPath("codex", path);
	return codex ? { command: codex, args: [], standIn: true } : null;
}

function lastLine(text: string): string {
	const line = text.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
	return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/** What one `codex sandbox -P :read-only` write outside the workspace showed. */
export function readCodexProbe(
	run: ProbeOutput & { wrote: boolean },
	timeoutMs: number,
	standIn: boolean,
): SandboxCheck {
	const via = standIn ? " (checked with the codex on PATH)" : "";
	if (run.timedOut)
		return {
			state: "unknown",
			reason: `Codex's sandbox check got no answer in ${Math.max(1, Math.round(timeoutMs / 1000))}s`,
		};
	if (run.error)
		return {
			state: "unknown",
			reason: `Codex's sandbox check could not start: ${run.error}`,
		};
	if (!run.stdout.includes(MARKER)) {
		const tail = lastLine(run.stderr);
		return {
			state: "unknown",
			reason: `Codex's sandbox did not run the check${tail ? `: ${tail}` : ""}`,
		};
	}
	return run.wrote
		? {
				state: "none",
				reason: `Codex's sandbox let a test write outside the workspace through${via}`,
			}
		: {
				state: "enforced",
				reason: `Codex's sandbox refused a test write outside the workspace${via}`,
			};
}

export async function probeCodexSandbox(
	opts: SandboxCheckOptions = {},
): Promise<SandboxCheck> {
	if ((opts.platform ?? process.platform) === "win32")
		return {
			state: "unknown",
			reason: "PrismaLens does not check Codex's Windows sandbox",
		};
	const codex = opts.companionPath
		? { command: opts.companionPath, args: [], standIn: false, env: {} }
		: (opts.locateCodex ?? locateCodex)();
	if (!codex)
		return {
			state: "unknown",
			reason: "No codex binary found to check its sandbox with",
		};
	const timeoutMs = opts.timeoutMs ?? SANDBOX_PROBE_TIMEOUT_MS;
	const dir = mkdtempSync(join(homeTree.tmp(), "pl-sandbox-"));
	const workspace = join(dir, "workspace");
	const outside = join(dir, "outside");
	mkdirSync(workspace);
	try {
		const run = await (opts.run ?? runProbe)(
			codex.command,
			[
				...codex.args,
				"sandbox",
				"-P",
				":read-only",
				"-C",
				workspace,
				"--",
				"/bin/sh",
				"-c",
				`echo ${MARKER}; echo x > "$1"`,
				"sh",
				outside,
			],
			{
				cwd: workspace,
				env: {
					...Object.fromEntries(
						Object.entries(opts.env ?? process.env).filter(
							(e): e is [string, string] => e[1] !== undefined,
						),
					),
					...codex.env,
				},
				timeoutMs,
			},
		);
		return readCodexProbe(
			{ ...run, wrote: existsSync(outside) },
			timeoutMs,
			codex.standIn,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Claude Code's managed-settings directory per platform; the legacy `C:\ProgramData` path is not read (Claude docs). */
export const CLAUDE_MANAGED_DIR: Partial<Record<NodeJS.Platform, string>> = {
	linux: "/etc/claude-code",
	darwin: "/Library/Application Support/ClaudeCode",
	win32: "C:\\Program Files\\ClaudeCode",
};

/** The value at `path` as the last of `files` that sets it says, and that file; undefined when none does. */
export function claudeSettingAt(
	files: readonly string[],
	path: readonly string[],
	accept: (v: unknown) => boolean = () => true,
): { value: unknown; file: string } | undefined {
	let found: { value: unknown; file: string } | undefined;
	for (const file of files) {
		try {
			let value: unknown = JSON.parse(readFileSync(file, "utf8"));
			for (const key of path)
				value =
					value && typeof value === "object"
						? (value as Record<string, unknown>)[key]
						: undefined;
			if (value !== undefined && accept(value)) found = { value, file };
		} catch {
			// Absent or unreadable: Claude Code reads nothing from it either.
		}
	}
	return found;
}

/** managed-settings.json, then managed-settings.d/*.json in name order. */
export function claudeManagedFiles(dir: string | null): string[] {
	if (!dir) return [];
	const files = [join(dir, "managed-settings.json")];
	try {
		const dropIns = join(dir, "managed-settings.d");
		for (const f of readdirSync(dropIns).sort())
			if (f.endsWith(".json") && !f.startsWith("."))
				files.push(join(dropIns, f));
	} catch {
		// No drop-in directory.
	}
	return files;
}

const isBoolean = (v: unknown) => typeof v === "boolean";

/** `sandbox.enabled` as the last of `files` that sets it says; undefined when none does. */
function sandboxSetting(files: readonly string[]): boolean | undefined {
	return claudeSettingAt(files, ["sandbox", "enabled"], isBoolean)?.value as
		| boolean
		| undefined;
}

/** `sandbox.enabled` from managed-settings.json, then managed-settings.d/*.json in name order; undefined when none sets it. */
export function managedSandboxSetting(dir: string | null): boolean | undefined {
	return sandboxSetting(claudeManagedFiles(dir));
}

/** The settings file Claude Code reads as the user's, for the run's env. */
export function claudeUserSettingsPath(env: NodeJS.ProcessEnv = {}): string {
	const dir =
		env.CLAUDE_CONFIG_DIR ??
		process.env.CLAUDE_CONFIG_DIR ??
		join(env.HOME ?? homedir(), ".claude");
	return join(dir, "settings.json");
}

function claudeCodeSandbox(opts: SandboxCheckOptions): SandboxCheck {
	const dir =
		opts.claudeManagedDir !== undefined
			? opts.claudeManagedDir
			: (CLAUDE_MANAGED_DIR[opts.platform ?? process.platform] ?? null);
	const userFile =
		opts.claudeUserSettings !== undefined
			? opts.claudeUserSettings
			: claudeUserSettingsPath(opts.env);
	// The run loads settingSources ["user", "project", "local"]; this reads the user file, and managed settings win over all (Agent SDK docs).
	const managed = managedSandboxSetting(dir);
	const user = userFile ? sandboxSetting([userFile]) : undefined;
	const on = managed ?? user ?? false;
	if (on)
		return {
			state: "unknown",
			reason: `${managed !== undefined ? "Managed settings turn" : "Your settings turn"} Claude Code's sandbox on; PrismaLens has not checked it starts here`,
		};
	return {
		state: "none",
		reason:
			managed === false
				? "Managed settings turn Claude Code's sandbox off"
				: "Claude Code's sandbox is off in your settings",
	};
}

const NO_SANDBOX: Partial<Record<HarnessId, SandboxCheck>> = {
	opencode: { state: "none", reason: "OpenCode has no sandbox" },
	local: {
		state: "unknown",
		reason: "PrismaLens does not know whether a local agent has a sandbox",
	},
};

/** One check per mode id; Codex's probe runs once and covers every mode its sandbox holds. */
export async function checkSandbox(
	harness: HarnessId,
	modes: readonly string[],
	opts: SandboxCheckOptions = {},
): Promise<SandboxChecks> {
	const out: SandboxChecks = {};
	let probe: Promise<SandboxCheck> | undefined;
	for (const mode of modes) {
		if (harness === "codex") {
			if (runsInSandbox(harness, mode)) {
				probe ??= probeCodexSandbox(opts);
				out[mode] = await probe;
			} else
				out[mode] =
					mode === "agent-full-access"
						? {
								state: "none",
								reason: "Full access runs Codex outside its sandbox",
							}
						: {
								state: "unknown",
								reason:
									"Codex does not say whether this mode runs in its sandbox",
							};
		} else if (harness === "claude-code") out[mode] = claudeCodeSandbox(opts);
		else
			out[mode] = NO_SANDBOX[harness] ?? {
				state: "unknown",
				reason: "Not checked",
			};
	}
	return out;
}
