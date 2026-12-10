// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolveWindowsPowerShell } from "./windows-powershell.js";

/**
 * How far a lock owner's process start may trail the lock's `startedAt` before
 * the pid reads as reused (#1356): the owner starts before it writes the lock,
 * and `ps -o lstart` and `/proc/stat` btime are only whole seconds.
 */
export const PID_REUSE_SLACK_MS = 10_000;

let clockTicks: number | null | undefined;

function linuxStartMs(pid: number): number | null {
	// Field 22 (starttime, in clock ticks since boot) counted after the `)` that
	// ends field 2, since a process name may itself hold spaces.
	const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
	const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
	const btime = Number(
		/^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1],
	);
	if (clockTicks === undefined) {
		const hz = Number(
			execFileSync("getconf", ["CLK_TCK"], {
				encoding: "utf8",
				windowsHide: true,
			}).trim(),
		);
		clockTicks = hz > 0 ? hz : null;
	}
	if (!clockTicks || !Number.isFinite(ticks) || !Number.isFinite(btime))
		return null;
	return btime * 1000 + (ticks * 1000) / clockTicks;
}

function commandStartMs(file: string, args: string[]): number | null {
	const out = execFileSync(file, args, {
		encoding: "utf8",
		env: { ...process.env, LC_ALL: "C" },
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 5_000,
		windowsHide: true,
	}).trim();
	const ms = Date.parse(out);
	return Number.isFinite(ms) ? ms : null;
}

/** When `pid` started, in epoch ms, or null when the platform cannot say. */
export function processStartMs(
	pid: number,
	platform: NodeJS.Platform = process.platform,
): number | null {
	try {
		if (platform === "linux") return linuxStartMs(pid);
		if (platform === "darwin")
			return commandStartMs("ps", ["-o", "lstart=", "-p", String(pid)]);
		if (platform === "win32")
			return commandStartMs(resolveWindowsPowerShell(), [
				"-NoProfile",
				"-NonInteractive",
				"-Command",
				`(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`,
			]);
	} catch {
		// Gone, or not ours to inspect: the caller keeps the pid-only answer.
	}
	return null;
}

/** True when a process that started at `startMs` cannot have written a lock stamped `startedAt`. */
export function startedAfterLock(
	startMs: number | null,
	startedAt: string,
): boolean {
	const stamped = Date.parse(startedAt);
	return (
		startMs !== null &&
		Number.isFinite(stamped) &&
		startMs > stamped + PID_REUSE_SLACK_MS
	);
}
