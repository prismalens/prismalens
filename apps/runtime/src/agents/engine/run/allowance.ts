// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What "Always allow" on one ask covers: this exact command, in its folder. PrismaLens holds
 * it for every agent, so Settings can list it and take it back. Any other call asks again.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { AskAllowance } from "@prismalens/wire";
import type { PermissionRequest } from "./permission.js";

type Call = NonNullable<PermissionRequest["toolCall"]>;

const SHELLS =
	/^(?:.*[\\/])?(?:ba|z|da)?sh(?:\.exe)?$|^(?:.*[\\/])?(?:powershell|pwsh)(?:\.exe)?$/i;
const SHELL_FLAG = /^-(?:l?c|Command)$/i;

/** The command as a person reads it, without the shell an agent wraps it in. */
function lineOf(command: string | readonly string[]): string {
	if (typeof command === "string") return command.trim();
	const [shell = "", flag = "", line, ...rest] = command;
	return line && !rest.length && SHELLS.test(shell) && SHELL_FLAG.test(flag)
		? line.trim()
		: command.join(" ").trim();
}

/** Relative inside the session's folder, so it holds in the project's other worktrees too. */
function folderOf(named: unknown, cwd: string): string {
	const dir =
		typeof named === "string" && named ? path.resolve(cwd, named) : cwd;
	const rel = path.relative(cwd, dir);
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
		? dir
		: rel;
}

/** Input that says how the call is told or timed, not what it does. */
const SAID = new Set([
	...["command", "cmd", "cwd", "workdir"],
	...["description", "title", "explanation", "justification", "reason"],
	...["timeout", "timeout_ms", "yield_time_ms", "max_output_tokens"],
	...["run_in_background", "is_background"],
]);

const clip = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s);

/** Null for anything but a command: an edit, a site or a tool is allowed one call at a time. */
export function allowanceOf(
	call: Call | undefined,
	cwd: string,
): AskAllowance | null {
	if (call?.kind !== "execute") return null;
	const raw =
		call.rawInput && typeof call.rawInput === "object"
			? (call.rawInput as Record<string, unknown>)
			: {};
	const command = raw.command ?? raw.cmd;
	const named =
		typeof command === "string" ||
		(Array.isArray(command) && command.every((w) => typeof w === "string"));
	const label = named ? lineOf(command) : "";
	if (!label) return null;
	// Anything else the call asks for, such as running outside a sandbox, is part of what was allowed.
	const more = Object.entries(raw)
		.filter(([k, v]) => !SAID.has(k) && v != null && v !== false)
		.sort(([a], [b]) => (a < b ? -1 : 1));
	return {
		rule: createHash("sha256")
			.update(
				JSON.stringify([command, folderOf(raw.workdir ?? raw.cwd, cwd), more]),
			)
			.digest("hex"),
		label: clip(label),
	};
}

/** What stands always allowed: `id` names it where a person can take it back. */
export type Standing = Pick<AskAllowance, "rule"> & { id?: string };

/** The standing allowance a person gave this very call, if any. */
export function standingFor(
	call: Call | undefined,
	cwd: string,
	allowed: readonly Standing[],
): Standing | undefined {
	if (!allowed.length) return undefined;
	const own = allowanceOf(call, cwd);
	return own ? allowed.find((a) => a.rule === own.rule) : undefined;
}
