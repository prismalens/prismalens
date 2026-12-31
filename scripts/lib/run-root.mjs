// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	closeSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { tryLock } from "fs-native-extensions";
import { onExit } from "signal-exit";

const PREFIX = "prismalens-test-";
const MARKER = ".prismalens-run-root";
const ROOT = /^prismalens-test-[A-Za-z0-9]{6}$/;
const LOCK = /^prismalens-test-[A-Za-z0-9]{6}\.lock$/;
const held = new Set();
const remove = (path) =>
	rmSync(path, { recursive: true, force: true, maxRetries: 10 });

// A root is reaped only when its lock file and its marker hold the same stamp naming it.
const stampOf = (name, token) => `prismalens-run-root:${name}:${token}\n`;
const isStampOf = (text, name) =>
	text === stampOf(name, text.slice(stampOf(name, "").length - 1, -1)) &&
	/:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\n$/.test(text);

/** lstat of a path this user owns, or undefined when nothing is there. */
function owned(path) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (stat && process.getuid && stat.uid !== process.getuid())
		throw new Error(`${path} belongs to another user`);
	return stat;
}

// The marker goes last, so a removal that fails part way can still be reaped later.
function removeRoot(root) {
	// Never list through a link: only the link itself goes.
	if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory())
		for (const name of readdirSync(root))
			if (name !== MARKER) remove(join(root, name));
	remove(root);
}

/**
 * A run root as Vitest, the script tests and Playwright share it: `env` points the OS temp inside
 * it. Its process holds an OS lock on it, so the next run can tell a killed run from a live one.
 */
export function createRunRoot() {
	// A root made inside another lives in its tmp, so it keeps the outer one from being reaped.
	if (process.env.PRISMALENS_TEST_ROOT)
		holdRunRoot(process.env.PRISMALENS_TEST_ROOT);
	reapRunRoots();
	const root = mkdtempSync(join(tmpdir(), PREFIX));
	const temp = join(root, "tmp");
	const stamp = stampOf(basename(root), randomUUID());
	let fd;
	try {
		mkdirSync(temp);
		writeFileSync(join(root, MARKER), stamp, { flag: "wx" });
		// Locked under another name first, so a reaper never sees the lock file unheld.
		fd = openSync(`${root}.new`, "wx+");
		writeFileSync(fd, stamp);
		if (!tryLock(fd, { shared: true }))
			throw new Error(`could not lock ${root}`);
		renameSync(`${root}.new`, `${root}.lock`);
	} catch (error) {
		if (fd !== undefined) closeSync(fd);
		rmSync(`${root}.new`, { force: true });
		remove(root);
		throw error;
	}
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
			removeRoot(root);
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
	// A root made inside others lives in their tmp, so each of them has to stay live too.
	for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir))
		if (ROOT.test(basename(dir))) holdOne(dir);
	holdOne(root);
}

function holdOne(root) {
	if (held.has(root)) return;
	let fd;
	try {
		fd = openSync(`${root}.lock`, "r+");
	} catch (error) {
		if (error.code === "ENOENT") return;
		throw error;
	}
	let locked = false;
	try {
		locked = tryLock(fd, { shared: true });
	} finally {
		if (!locked) closeSync(fd);
	}
	if (!locked) throw new Error(`${root} is being removed by another run`);
	held.add(root);
}

/** Removes the roots in the OS temp whose every holder has died without removing them. */
export function reapRunRoots(dir = tmpdir()) {
	for (const name of readdirSync(dir)) {
		if (!LOCK.test(name)) continue;
		const lock = join(dir, name);
		let fd;
		try {
			if (!owned(lock)?.isFile()) continue;
			fd = openSync(lock, "r+");
			if (!tryLock(fd)) continue;
			const stamp = readFileSync(fd, "utf8");
			const id = name.slice(0, -".lock".length);
			if (!isStampOf(stamp, id)) continue;
			const root = join(dir, id);
			const stat = owned(root);
			if (stat) {
				if (!stat.isDirectory()) continue;
				// An empty folder has nothing to lose, marker or not.
				if (readdirSync(root).length === 0) rmdirSync(root);
				else {
					const marker = join(root, MARKER);
					if (!owned(marker)?.isFile()) continue;
					if (readFileSync(marker, "utf8") !== stamp) continue;
					removeRoot(root);
				}
			}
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
