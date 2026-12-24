// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { rm } from "@prismalens/config/held-files";
import {
	containPrevious,
	osHost,
	readReceipt,
	stampOf,
	treeOf,
	writeReceipt,
} from "../../infrastructure/dispatch/harness-receipt.js";
import { runDirFor } from "../../infrastructure/dispatch/investigation-run.js";
import { isProcessAlive } from "../../infrastructure/dispatch/process-signals.js";

/** What the wrapper wrote as its command ended. */
export interface CommandResult {
	code: number | null;
	signal: string | null;
	error?: string;
	bytes: number;
	output: string;
	endedAt: string;
}

const LAUNCH_TIMEOUT_MS = 30_000;
const WRAPPER = fileURLToPath(
	new URL(`./command-wrapper${extname(import.meta.url)}`, import.meta.url),
);

export const commandDir = (threadId: string, id: string) =>
	join(runDirFor(threadId), "commands", id);

/** Starts the command behind its wrapper and records the wrapper's process beside its files. */
export async function launchCommand(
	dir: string,
	spec: { command: string; cwd: string },
	env: Record<string, string>,
): Promise<void> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await writeFile(join(dir, "command.json"), JSON.stringify(spec), {
		mode: 0o600,
	});
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[WRAPPER, "launch", dir],
		{
			env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
			timeout: LAUNCH_TIMEOUT_MS,
			windowsHide: true,
		},
	);
	const pid = Number(stdout.trim());
	if (!Number.isInteger(pid) || pid <= 0)
		throw new Error("The command's wrapper did not start.");
	writeReceipt(
		dir,
		pid,
		undefined,
		process.platform === "win32" ? undefined : stampOf(pid),
	);
}

export async function readResult(dir: string): Promise<CommandResult | null> {
	try {
		return JSON.parse(
			await readFile(join(dir, "result.json"), "utf8"),
		) as CommandResult;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw e;
	}
}

/** The wrapper's pid still answers. `sure` also proves on Windows that it is the same process, which lists them all. */
export async function isRunning(dir: string, sure = false): Promise<boolean> {
	const receipt = readReceipt(dir);
	if (!receipt || !isProcessAlive(receipt.pid)) return false;
	const host = osHost();
	if (host.platform !== "win32")
		return host.startOf(receipt.pid) === (receipt.leaderStart ?? null);
	if (!sure) return true;
	return treeOf(receipt, await host.list()).some((p) => p.pid === receipt.pid);
}

/** Ends the command and everything it started; false when some of it is still there. */
export async function killCommand(dir: string): Promise<boolean> {
	return (await containPrevious(readReceipt(dir))).gone;
}

export const clearCommandFiles = (dir: string) =>
	rm(dir, { recursive: true, force: true });
