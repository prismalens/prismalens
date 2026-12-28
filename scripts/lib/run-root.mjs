// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	closeSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	renameSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryLock } from "fs-native-extensions";
import { onExit } from "signal-exit";

const PREFIX = "prismalens-test-";
// Only a root with this file beside it is ever reaped.
const LOCK = /^prismalens-test-[A-Za-z0-9]{6}\.lock$/;
const held = new Set();
const remove = (path) =>
	rmSync(path, { recursive: true, force: true, maxRetries: 10 });

/**
 * A run root as Vitest, the script tests and Playwright share it: `env` points the OS temp inside
 * it. Its process holds an OS lock on it, so the next run can tell a killed run from a live one.
 */
export function createRunRoot() {
	reapRunRoots();
	const root = mkdtempSync(join(tmpdir(), PREFIX));
	const temp = join(root, "tmp");
	mkdirSync(temp);
	// Locked under another name first, so a reaper never sees the lock file unheld.
	const fd = openSync(`${root}.new`, "wx+");
	tryLock(fd, { shared: true });
	renameSync(`${root}.new`, `${root}.lock`);
	let removed = false;
	return {
		root,
		env: {
			PRISMALENS_TEST_ROOT: root,
			TMPDIR: temp,
			TEMP: temp,
			TMP: temp,
		},
		/** Throws when something in the root is still held. */
		remove: () => {
			if (removed) return;
			remove(root);
			removed = true;
			closeSync(fd);
			rmSync(`${root}.lock`, { force: true });
		},
	};
}

/**
 * For a process that uses a root another one made: the root counts as live until this one ends too.
 * A root without a lock file is its caller's own, and is left alone.
 */
export function holdRunRoot(root) {
	if (held.has(root)) return;
	let fd;
	try {
		fd = openSync(`${root}.lock`, "r+");
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw error;
	}
	if (!tryLock(fd, { shared: true }))
		throw new Error(`${root} is being removed by another run`);
	held.add(root);
}

/** Removes the roots in the OS temp whose every holder has died without removing them. */
export function reapRunRoots(dir = tmpdir()) {
	for (const name of readdirSync(dir)) {
		if (!LOCK.test(name)) continue;
		const lock = join(dir, name);
		let fd;
		try {
			if (!lstatSync(lock).isFile()) continue;
			fd = openSync(lock, "r+");
			if (!tryLock(fd)) continue;
			remove(lock.slice(0, -".lock".length));
			rmSync(lock, { force: true });
		} catch {
			// Gone already, another user's, or still held open: the lock stays for a later run.
		} finally {
			if (fd !== undefined) closeSync(fd);
		}
	}
}

const warn = (root, error) =>
	console.warn(`left behind: ${root} (${error.message})`);

/** A run root this process removes as it ends, also on a signal; `failed` hears a refused removal. */
export function ownRunRoot(failed = warn) {
	const run = createRunRoot();
	const dispose = () => {
		try {
			run.remove();
		} catch (error) {
			failed(run.root, error);
		}
	};
	process.on("exit", dispose);
	onExit((_code, signal) => {
		if (signal) dispose();
	});
	return run;
}
