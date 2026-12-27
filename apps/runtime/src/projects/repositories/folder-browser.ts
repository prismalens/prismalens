// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Dir } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
	type BrowseFoldersResult,
	FOLDER_LIST_MAX,
	FOLDER_READ_MS,
	type FolderEntry,
} from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import { sameAsDisk } from "../../threads/dispatch/folder-lock.js";

class ReadTimeout extends Error {}
class Busy extends Error {}

/**
 * Listings with a file system operation still running, answered or not: a stalled drive holds
 * a thread each. A listing runs one operation at a time and keeps its slot until the last one,
 * its directory's close included, settles, so the cap bounds every pending operation (#1020).
 */
let outstanding = 0;
const MAX_READS = 2;

export const outstandingReads = () => outstanding;

interface Budget {
	deadline: number;
	/** The listing's operation still running, if any; its close waits for it. */
	inflight?: Promise<unknown>;
}

function beforeDeadline<T>(op: Promise<T>, left: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	return Promise.race([
		op,
		new Promise<never>((_, reject) => {
			timer = clock.setTimeout(() => reject(new ReadTimeout()), left);
		}),
	]).finally(() => clock.clearTimeout(timer));
}

function timed<T>(make: () => Promise<T>, b: Budget): Promise<T> {
	const left = b.deadline - clock.now();
	if (left <= 0) return Promise.reject(new ReadTimeout());
	const op = make().finally(() => {
		b.inflight = undefined;
	});
	b.inflight = op;
	return beforeDeadline(op, left);
}

async function hasGit(dir: string, b: Budget): Promise<boolean> {
	try {
		const st = await timed(() => lstat(join(dir, ".git")), b);
		return st.isDirectory() || st.isFile();
	} catch (e) {
		if (e instanceof ReadTimeout || e instanceof Busy) throw e;
		// A folder that cannot be searched may hold a repository: the listing is then partial.
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "EACCES" || code === "EPERM") throw e;
		return false;
	}
}

/** `dir` or the nearest folder above it that holds a `.git`, so a pick here adds as a Repo. */
async function repoRoot(dir: string, b: Budget): Promise<string | null> {
	for (let at = dir, n = 0; n < 64; n++) {
		if (await hasGit(at, b)) return at;
		const up = dirname(at);
		if (up === at) return null;
		at = up;
	}
	return null;
}

/** A folder above `path` is a link; without one, the disk only spells the same folder differently. */
async function throughLink(path: string, b: Budget): Promise<boolean> {
	for (let at = dirname(path); at !== dirname(at); at = dirname(at)) {
		if ((await timed(() => lstat(at), b)).isSymbolicLink()) return true;
	}
	return false;
}

function failed(path: string, e: unknown): BrowseFoldersResult {
	if (e instanceof ReadTimeout) return { ok: false, path, error: "timeout" };
	if (e instanceof Busy) return { ok: false, path, error: "busy" };
	const code = (e as NodeJS.ErrnoException).code;
	if (code === "EACCES" || code === "EPERM")
		return { ok: false, path, error: "denied" };
	if (code === "ENOENT" || code === "ENOTDIR")
		return { ok: false, path, error: "missing" };
	throw e;
}

export interface BrowseOptions {
	home?: string;
	max?: number;
	readMs?: number;
	/** Reads still running past which a listing answers busy rather than queue another. */
	maxReads?: number;
}

/**
 * WSL and Cygwin store a character Windows forbids in a name (`:`, `*`, `?`...) as the
 * private-use U+F0xx; no font draws it, so the list names the character it stands for.
 */
export function readableName(name: string): string {
	return name.replace(/[-]/g, (c) =>
		String.fromCharCode(c.charCodeAt(0) - 0xf000),
	);
}

/**
 * The folders directly inside `raw` (null: home), for the host's Add project browser (#1020).
 * File names never leave here, links and junctions are neither listed nor followed, and the
 * whole read shares one deadline; a read still in flight then closes its handle when it ends.
 */
export async function browseFolders(
	raw: string | null,
	opts: BrowseOptions = {},
): Promise<BrowseFoldersResult> {
	const home = opts.home ?? homedir();
	const typed = raw ?? home;
	const expanded =
		typed === "~"
			? home
			: typed.startsWith("~/") || typed.startsWith("~\\")
				? join(home, typed.slice(2))
				: typed;
	if (!isAbsolute(expanded))
		return { ok: false, path: typed, error: "not-absolute" };
	let path = resolve(expanded);
	if (outstanding >= (opts.maxReads ?? MAX_READS))
		return { ok: false, path, error: "busy" };
	outstanding++;
	const max = opts.max ?? FOLDER_LIST_MAX;
	const b: Budget = { deadline: clock.now() + (opts.readMs ?? FOLDER_READ_MS) };
	const entries: FolderEntry[] = [];
	let truncated = false;
	let root: string | null = null;
	let dir: Dir | undefined;
	try {
		const st = await timed(() => lstat(path), b);
		if (st.isSymbolicLink() || !st.isDirectory())
			return { ok: false, path, error: "not-folder" };
		// A linked parent would list somewhere else under this name (#1020).
		const real = await timed(() => realpath(path), b);
		if (!sameAsDisk(path, real)) {
			if (await throughLink(path, b)) return { ok: false, path, error: "link" };
			path = real;
		}
		const open = await timed(async () => {
			dir = await opendir(path);
			return dir;
		}, b);
		for (;;) {
			const d = await timed(() => open.read(), b);
			if (!d) break;
			// A Dirent is not followed: a link or junction is never a directory here.
			if (!d.isDirectory()) continue;
			if (entries.length >= max) {
				truncated = true;
				break;
			}
			entries.push({
				name: readableName(d.name),
				path: join(path, d.name),
				hidden: d.name.startsWith("."),
				git: false,
			});
		}
		try {
			for (const e of entries) e.git = await hasGit(e.path, b);
			root = await repoRoot(path, b);
		} catch {
			truncated = true;
		}
	} catch (e) {
		const short = e instanceof ReadTimeout || e instanceof Busy;
		if (!short || entries.length === 0) return failed(path, e);
		truncated = true;
	} finally {
		if (!b.inflight && !dir) {
			outstanding--;
		} else {
			const cleanup = (async () => {
				try {
					await b.inflight?.catch(() => {});
					await dir?.close().catch(() => {});
				} finally {
					outstanding--;
				}
			})();
			// Answer by the same deadline, but keep the slot until cleanup settles (#1020).
			const left = b.deadline - clock.now();
			if (left > 0) await beforeDeadline(cleanup, left).catch(() => {});
			else void cleanup.catch(() => {});
		}
	}
	entries.sort((a, b) => a.name.localeCompare(b.name));
	const parent = dirname(path);
	return {
		ok: true,
		path,
		parent: parent === path ? null : parent,
		git: !!root,
		...(root && root !== path ? { root } : {}),
		entries,
		truncated,
	};
}
