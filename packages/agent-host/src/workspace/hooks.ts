// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { killProcessTreeAndWait } from "../process.js";

/** A setup is cancelled after this much silence; a teardown is cut off after this long (#925). */
export const SETUP_SILENCE_MS = 5 * 60_000;
export const TEARDOWN_CAP_MS = 60_000;

/** How long output still in the pipes is read once the shell has exited. */
const DRAIN_MS = 500;

/** A user's shell command per OS family; the one for this platform runs. */
export interface OsCommands {
	posix?: string;
	windows?: string;
}

export type HookStatus =
	"ok" | "failed" | "silent" | "capped" | "aborted" | "not-started";

export interface HookResult {
	/** The script it was; absent for a plain setup or teardown command. */
	name?: string;
	status: HookStatus;
	exitCode: number | null;
	/** The last 64 KiB of stdout and stderr, for the run log. */
	output: string;
}

export function commandFor(
	commands: OsCommands | undefined,
	platform: NodeJS.Platform = process.platform,
): string | undefined {
	const cmd = platform === "win32" ? commands?.windows : commands?.posix;
	return cmd?.trim() ? cmd : undefined;
}

/** One of a user's scripts at a moment; `in` is a folder below the checkout. */
export interface HookStep extends OsCommands {
	name?: string;
	in?: string;
}

const isFolder = (path: string) =>
	stat(path).then(
		(s) => s.isDirectory(),
		() => false,
	);

/** Runs every step in order, whatever became of the one before; only an abort ends it. `capMs` is for all of them. */
export async function runHooks(
	steps: readonly HookStep[],
	opts: Parameters<typeof runHook>[1],
): Promise<HookResult[]> {
	const deadline = opts.capMs ? Date.now() + opts.capMs : null;
	const results: HookResult[] = [];
	for (const step of steps) {
		const cmd = commandFor(step);
		if (!cmd) continue;
		const cwd = step.in ? join(opts.cwd, step.in) : opts.cwd;
		const left = deadline ? deadline - Date.now() : null;
		const ran: HookResult =
			left !== null && left <= 0
				? { status: "capped", exitCode: null, output: "" }
				: !(await isFolder(cwd))
					? {
							status: "not-started",
							exitCode: null,
							output: `The folder ${step.in ?? cwd} does not exist.`,
						}
					: await runHook(cmd, {
							...opts,
							cwd,
							...(left !== null ? { capMs: left } : {}),
						});
		results.push({ ...(step.name ? { name: step.name } : {}), ...ran });
		if (ran.status === "aborted") break;
	}
	return results;
}

/**
 * Runs the user's own command in their shell; `silenceMs` restarts on each output chunk, `capMs` does not.
 * Settles on the shell's exit, not on `close`: a process it left in the background can hold stdout for ever.
 */
export function runHook(
	command: string,
	opts: {
		cwd: string;
		env: Record<string, string>;
		silenceMs?: number;
		capMs?: number;
		onOutput?: (chunk: string) => void;
		signal?: AbortSignal;
	},
): Promise<HookResult> {
	return new Promise((resolve) => {
		const child = spawn(command, {
			cwd: opts.cwd,
			env: opts.env,
			shell: true,
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			windowsHide: true,
		});
		let output = "";
		let status: HookStatus | null = null;
		let ended = false;
		let silence: NodeJS.Timeout | undefined;
		const arm = () => {
			if (!opts.silenceMs || ended) return;
			clearTimeout(silence);
			silence = setTimeout(() => stop("silent"), opts.silenceMs);
		};
		const cap = opts.capMs
			? setTimeout(() => stop("capped"), opts.capMs)
			: undefined;
		const take = (chunk: Buffer) => {
			const text = chunk.toString("utf8");
			output = (output + text).slice(-64 * 1024);
			opts.onOutput?.(text);
			arm();
		};
		child.stdout.on("data", take);
		child.stderr.on("data", take);
		arm();
		const abort = () => stop("aborted");
		const end = () => {
			ended = true;
			clearTimeout(silence);
			clearTimeout(cap);
			opts.signal?.removeEventListener("abort", abort);
		};
		const settle = (code: number | null) => {
			end();
			for (const pipe of [child.stdout, child.stderr]) {
				// Still read, so a background process can go on writing, but no longer kept waiting for.
				pipe.off("data", take);
				pipe.resume();
				(pipe as Socket).unref();
			}
			resolve({
				status: status ?? (code === 0 ? "ok" : "failed"),
				// A stopped script has no code of its own: Windows would report the killer's 1.
				exitCode: status ? null : code,
				output,
			});
		};
		const closed = new Promise<void>((done) =>
			child.once("close", () => done()),
		);
		const drain = async (code: number | null) => {
			await Promise.race([closed, delay(DRAIN_MS)]);
			settle(code);
		};
		function stop(why: HookStatus) {
			if (ended) return;
			status = why;
			end();
			void killProcessTreeAndWait(child, "SIGKILL").then(() =>
				drain(child.exitCode),
			);
		}
		child.once("error", (err) => {
			output += err.message;
			if (child.pid === undefined) status ??= "not-started";
			settle(null);
		});
		child.once("exit", (code) => {
			if (ended) return;
			end();
			void drain(code);
		});
		opts.signal?.addEventListener("abort", abort, { once: true });
		if (opts.signal?.aborted) abort();
	});
}
