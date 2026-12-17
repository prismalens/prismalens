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
const RETRIES = 5;
const WAIT_MS = 100;

/** How long to wait before trying again; throws `error` when trying again cannot help. */
function waitAfter(error: unknown, attempt: number): number {
	const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
	if (
		process.platform !== "win32" ||
		attempt >= RETRIES ||
		!HELD.includes(code)
	)
		throw error;
	return WAIT_MS * (attempt + 1);
}

const held =
	<A extends unknown[]>(action: (...args: A) => Promise<void>) =>
	async (...args: A): Promise<void> => {
		for (let attempt = 0; ; attempt++) {
			try {
				return await action(...args);
			} catch (error) {
				const ms = waitAfter(error, attempt);
				await new Promise((resolve) => setTimeout(resolve, ms));
			}
		}
	};

const heldSync =
	<A extends unknown[]>(action: (...args: A) => void) =>
	(...args: A): void => {
		for (let attempt = 0; ; attempt++) {
			try {
				action(...args);
				return;
			} catch (error) {
				const ms = waitAfter(error, attempt);
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
			}
		}
	};

export const rename = held((from: string, to: string) => fsp.rename(from, to));
export const unlink = held((path: string) => fsp.unlink(path));
export const rmdir = held((path: string) => fsp.rmdir(path));
export const renameSync = heldSync((from: string, to: string) =>
	fs.renameSync(from, to),
);
export const unlinkSync = heldSync((path: string) => fs.unlinkSync(path));
export const rmdirSync = heldSync((path: string) => fs.rmdirSync(path));

/** Node's `rm` retries by itself once it is given a count. */
const retrying = (options?: fs.RmOptions): fs.RmOptions => ({
	maxRetries: process.platform === "win32" ? RETRIES : 0,
	...options,
});
export const rm = (path: string, options?: fs.RmOptions): Promise<void> =>
	fsp.rm(path, retrying(options));
export const rmSync = (path: string, options?: fs.RmOptions): void =>
	fs.rmSync(path, retrying(options));
