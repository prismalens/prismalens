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
import {
	type AccessLevel,
	type HarnessId,
	mergeConfigPatch,
} from "@prismalens/config/harness";
import type { LocalDefault } from "@prismalens/contracts/schemas";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { CLAUDE_MANAGED_DIR, claudeManagedFiles } from "./sandbox-check.js";

export interface LocalDefaultOptions {
	platform?: NodeJS.Platform;
	/** Claude Code's managed-settings directory; this platform's by default. */
	claudeManagedDir?: string | null;
	/** A file that could not be parsed, for the host's debug log. */
	onDebug?: (message: string) => void;
}

type Permission = LocalDefault["permission"];
const NONE: LocalDefault = { permission: null };
const unread = (file: string): LocalDefault => ({
	permission: { level: null, file, value: "", unread: true },
});

/** What {@link readOnce} returns for a file that is there but cannot be opened or parsed. */
const BROKEN = Symbol("broken");

/** One read decides both the value and whether it failed; a second could find another file. Undefined when absent. */
function readOnce(path: string, parse: (text: string) => unknown): unknown {
	try {
		return parse(readFileSync(path, "utf8"));
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		return code === "ENOENT" || code === "ENOTDIR" ? undefined : BROKEN;
	}
}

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
	const read = (file: string) => {
		const config = readOnce(file, JSON.parse);
		return {
			file: shown(file, home),
			broken: config === BROKEN,
			value: at(config, "permissions", "defaultMode"),
		};
	};
	const managed = claudeManagedFiles(managedDir).map(read);
	const own = read(user);
	const found =
		managed.filter((f) => f.value !== undefined).at(-1) ??
		(own.value === undefined ? undefined : own);
	if (!found) {
		const broken = [...managed, own].find((f) => f.broken);
		return broken ? unread(broken.file) : NONE;
	}
	const { value, file } = found;
	if (typeof value !== "string") return unread(file);
	const id = CLAUDE_ALIASES[value.toLowerCase()];
	const level = (id && CLAUDE_LEVEL[id]) || null;
	// A managed file wins over this value, and may name a narrower level.
	const broken = level ? undefined : managed.find((f) => f.broken);
	if (broken) return unread(broken.file);
	return { permission: { level, file, value } };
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
	const read = readOnce(path, parseToml);
	if (read === undefined) return NONE;
	if (read === BROKEN) {
		onDebug?.(`could not read ${path}`);
		return unread(shown(path, home));
	}
	const config = read as Record<string, unknown>;
	const profileName = config.profile;
	const profile =
		typeof profileName === "string"
			? at(config, "profiles", profileName)
			: undefined;
	const pick = (k: string): unknown => at(profile, k) ?? config[k];
	const sandbox = pick("sandbox_mode");
	const approval = pick("approval_policy");
	if (approval !== undefined && typeof approval !== "string")
		return unread(shown(path, home));
	if (sandbox === undefined) return NONE;
	if (typeof sandbox !== "string" || !sandbox) return unread(shown(path, home));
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
		return unread("its settings file");
	}
}
