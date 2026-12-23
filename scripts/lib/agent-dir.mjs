// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Deletes a folder a real agent worked in. Closing an agent waits for the program PrismaLens
// started; an agent behind an adapter exits a moment later and still writes into its home.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const WAIT_MS = 10_000;

/** The processes started with `dir` in their environment, as "pid name"; Linux alone can say. */
export function processesUsing(/** @type {string} */ dir) {
	if (process.platform !== "linux") return [];
	return readdirSync("/proc").flatMap((pid) => {
		if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return [];
		try {
			if (!readFileSync(`/proc/${pid}/environ`, "utf8").includes(dir))
				return [];
			const [program = ""] = readFileSync(`/proc/${pid}/cmdline`, "utf8").split(
				"\0",
			);
			return [`${pid} ${basename(program)}`];
		} catch {
			return []; // exited since the listing, or another user's
		}
	});
}

/**
 * Removes `dir` once no process started with it is left, or after `waitMs`, naming who stayed.
 * @param {string} dir
 * @param {number} [waitMs]
 */
export async function removeAgentDir(dir, waitMs = WAIT_MS) {
	const until = Date.now() + waitMs;
	let left = processesUsing(dir);
	while (left.length && Date.now() < until) {
		await sleep(20);
		left = processesUsing(dir);
	}
	if (left.length)
		console.error(
			`still running after ${waitMs} ms in ${dir}: ${left.join(", ")}`,
		);
	rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
