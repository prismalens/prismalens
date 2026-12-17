// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Node's renames and deletes, for files the app owns. Windows briefly holds a file just
 * written or run (a virus scan, a closing handle), so there each one waits and tries again.
 * Biome's `no-bare-file-move` rule keeps product code off the bare ones.
 */
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";

const HELD = ["EBUSY", "EPERM", "EACCES"];
/** What else Node's own `rm` retries. */
const NODE_RM = ["ENOTEMPTY", "EMFILE", "ENFILE"];
interface Policy {
	codes: readonly string[];
	retries: number;
	waitMs: number;
}
const DEFAULT: Policy = { codes: HELD, retries: 5, waitMs: 100 };

/** How long to wait before trying again; throws `error` when trying again cannot help. */
function waitAfter(error: unknown, attempt: number, p: Policy): number {
	const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
	if (
		process.platform !== "win32" ||
		attempt >= p.retries ||
		!p.codes.includes(code)
	)
		throw error;
	return p.waitMs * (attempt + 1);
}

async function held(action: () => Promise<void>, p = DEFAULT): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await action();
		} catch (error) {
			const ms = waitAfter(error, attempt, p);
			await new Promise((resolve) => setTimeout(resolve, ms));
		}
	}
}

function heldSync(action: () => void, p = DEFAULT): void {
	for (let attempt = 0; ; attempt++) {
		try {
			action();
			return;
		} catch (error) {
			const ms = waitAfter(error, attempt, p);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
		}
	}
}

export const rename = (from: string, to: string) =>
	held(() => fsp.rename(from, to));
export const unlink = (path: string) => held(() => fsp.unlink(path));
export const rmdir = (path: string) => held(() => fsp.rmdir(path));
export const renameSync = (from: string, to: string) =>
	heldSync(() => fs.renameSync(from, to));
export const unlinkSync = (path: string) => heldSync(() => fs.unlinkSync(path));
export const rmdirSync = (path: string) => heldSync(() => fs.rmdirSync(path));

/**
 * Node's own `rm` retry leaves out EACCES, and in some Node 24 releases its sync one does not
 * wait, so on Windows the caller's count and delay drive this loop instead.
 */
function removal(options: fs.RmOptions = {}): [fs.RmOptions, Policy] {
	if (process.platform !== "win32") return [options, DEFAULT];
	const {
		maxRetries: retries = DEFAULT.retries,
		retryDelay: waitMs = DEFAULT.waitMs,
		...rest
	} = options;
	return [rest, { codes: [...HELD, ...NODE_RM], retries, waitMs }];
}
export function rm(path: string, options?: fs.RmOptions): Promise<void> {
	const [rest, policy] = removal(options);
	return held(() => fsp.rm(path, rest), policy);
}
export function rmSync(path: string, options?: fs.RmOptions): void {
	const [rest, policy] = removal(options);
	heldSync(() => fs.rmSync(path, rest), policy);
}
