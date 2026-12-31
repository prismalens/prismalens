// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolveWindowsPowerShell } from "./windows-powershell.js";

/**
 * A token for when a process started, recorded in the lock and compared, never
 * turned into wall-clock time (#1356): Linux's raw starttime ticks since boot
 * (`/proc/<pid>/stat` field 22), which a clock change does not move, and the
 * creation time macOS and Windows store with the process, in UTC ms.
 */
export type ProcessStart = `ticks:${number}` | `ms:${number}`;

/** `ps lstart` and `Get-Process` round to whole seconds. */
const MS_TOLERANCE = 2_000;

/** Field 22, counted after the `)` that ends field 2, since a process name may hold spaces. */
export function linuxStartTicks(stat: string): number | null {
	const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
	return Number.isSafeInteger(ticks) ? ticks : null;
}

function commandMs(
	file: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	zone = "",
): number | null {
	const out = execFileSync(file, args, {
		encoding: "utf8",
		env,
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 5_000,
		windowsHide: true,
	}).trim();
	const ms = Date.parse(`${out}${zone}`);
	return Number.isFinite(ms) ? ms : null;
}

/** When `pid` started, as a {@link ProcessStart}, or null when the platform cannot say. */
export function processStart(
	pid: number,
	platform: NodeJS.Platform = process.platform,
): ProcessStart | null {
	try {
		if (platform === "linux") {
			const ticks = linuxStartTicks(readFileSync(`/proc/${pid}/stat`, "utf8"));
			return ticks === null ? null : `ticks:${ticks}`;
		}
		const ms =
			platform === "darwin"
				? // UTC in and out, so a time zone or DST change does not move it.
					commandMs(
						"ps",
						["-o", "lstart=", "-p", String(pid)],
						{
							...process.env,
							LC_ALL: "C",
							TZ: "UTC",
						},
						" GMT",
					)
				: platform === "win32"
					? commandMs(
							resolveWindowsPowerShell(),
							[
								"-NoProfile",
								"-NonInteractive",
								"-Command",
								// .NET, not Get-Process: a cmdlet loads its module, which on a fresh profile rebuilds PowerShell's module cache first.
								`[System.Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().ToString('o')`,
							],
							process.env,
						)
					: null;
		if (ms === null) return null;
		return `ms:${ms}`;
	} catch {
		// Gone, or not ours to inspect: the caller keeps the pid-only answer.
	}
	return null;
}

/**
 * This process's own token, read without a child process so taking a lock stays
 * fast: `performance.timeOrigin` is when Node started, within the 2 s tolerance of
 * the creation time a reader gets from `ps` or `Get-Process`.
 */
export function ownProcessStart(
	platform: NodeJS.Platform = process.platform,
): ProcessStart | null {
	if (platform === "linux") return processStart(process.pid, platform);
	if (platform === "darwin" || platform === "win32")
		return `ms:${Math.round(performance.timeOrigin)}`;
	return null;
}

/**
 * False only on robust evidence that the process now at the pid is not the one
 * that recorded `recorded`: both tokens known, of one kind, and different.
 * Anything unknown keeps the pid-only answer, so a live owner is never reclaimed on a guess.
 */
export function sameProcess(
	recorded: unknown,
	now: ProcessStart | null,
): boolean {
	// A malformed record (not a string) is unknown, never proof of reuse.
	if (typeof recorded !== "string" || !recorded || !now) return true;
	const [kind, value] = recorded.split(":");
	const [nowKind, nowValue] = now.split(":");
	if (kind !== nowKind || !value || !nowValue) return true;
	const a = Number(value);
	const b = Number(nowValue);
	if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
	return kind === "ticks" ? a === b : Math.abs(a - b) <= MS_TOLERANCE;
}
