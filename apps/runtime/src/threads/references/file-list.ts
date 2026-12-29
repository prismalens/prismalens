// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { programOnPath } from "@prismalens/agent-host/path-lookup";
import { gitEnv } from "../../agents/harness/git-env.js";
import * as clock from "../../host/clock.js";

// `ignore` ships CommonJS whose default export NodeNext types cannot call.
interface Ignore {
	add(patterns: string | string[]): Ignore;
	ignores(path: string): boolean;
}
const ignore = createRequire(import.meta.url)("ignore") as () => Ignore;

const run = promisify(execFile);

export const FILE_LIST_CAP = 50_000;
export const FILE_LIST_TTL_MS = 60_000;
/** The most folders a plain-folder walk opens. */
export const DIR_WALK_CAP = 20_000;

export interface FileList {
	/** Workspace-relative paths with `/` separators; folders end with `/`. */
	paths: string[];
	truncated: boolean;
	/** git did not answer in time: the list is empty, not a folder without a repo. */
	timedOut?: true;
}

export const FILE_LIST_TIMED_OUT =
	"Listing this folder's files timed out. Try again in a moment.";

/** `git ls-files` (tracked and untracked, ignores honoured) in a repo; null outside one. */
async function gitFiles(root: string): Promise<string[] | null | "timed-out"> {
	const git = programOnPath("git");
	if (!git) return null;
	try {
		const { stdout } = await run(
			git,
			[
				"-c",
				"core.fsmonitor=",
				"ls-files",
				"-z",
				"--cached",
				"--others",
				"--exclude-standard",
			],
			{
				windowsHide: true,
				cwd: root,
				env: gitEnv({ source: "machine", coreSshCommand: null }),
				maxBuffer: 64 * 1024 * 1024,
				timeout: 10_000,
			},
		);
		return stdout.split("\0").filter(Boolean);
	} catch (e) {
		// execFile's timeout kills git with SIGTERM: a slow repo, not a missing one.
		if ((e as { killed?: boolean }).killed) return "timed-out";
		return null;
	}
}

/**
 * A plain folder, walked asynchronously and honouring its root `.gitignore`. It stops at
 * `cap` files or `dirCap` folders, so a tree of empty folders cannot run on (#1024).
 */
export async function walk(
	root: string,
	cap: number,
	dirCap = DIR_WALK_CAP,
): Promise<{ files: string[]; dirs: number; truncated: boolean }> {
	// The root itself may be a link (a symlinked or junctioned workspace): walk what it names.
	let realRoot: string;
	try {
		realRoot = await realpath(root);
	} catch {
		return { files: [], dirs: 0, truncated: false };
	}
	const ig = ignore().add([".git", "node_modules"]);
	const gi = join(realRoot, ".gitignore");
	if (existsSync(gi)) ig.add(await readFile(gi, "utf8"));
	const files: string[] = [];
	const stack = [realRoot];
	let dirs = 0;
	while (stack.length && files.length <= cap && dirs < dirCap) {
		const dir = stack.pop() as string;
		dirs++;
		const entries = await readDirSafely(dir, realRoot);
		if (!entries) continue;
		for (const e of entries) {
			const abs = join(dir, e.name);
			const rel = relative(realRoot, abs).split(sep).join("/");
			if (e.isDirectory()) {
				if (ig.ignores(`${rel}/`)) continue;
				stack.push(abs);
			} else if (e.isFile() && !ig.ignores(rel)) files.push(rel);
		}
	}
	return { files, dirs, truncated: stack.length > 0 || files.length > cap };
}

/** The calls `readDirSafely` makes; a test injects them to swap a folder mid-read. */
export interface DirFs {
	lstat: typeof lstat;
	readdir: typeof readdir;
	realpath: typeof realpath;
}
const nodeFs: DirFs = { lstat, readdir, realpath };

/**
 * A folder's entries, or null when it is gone, is a link, or resolves to somewhere else
 * (or outside `root`) after it was read: a swap between lstat and readdir is discarded (#1024).
 */
export async function readDirSafely(
	dir: string,
	root: string,
	fs: DirFs = nodeFs,
): Promise<import("node:fs").Dirent[] | null> {
	try {
		const st = await fs.lstat(dir);
		if (st.isSymbolicLink() || !st.isDirectory()) return null;
		const before = await fs.realpath(dir);
		const entries = await fs.readdir(dir, { withFileTypes: true });
		const after = await fs.realpath(dir);
		const realRoot = await fs.realpath(root);
		const rel = relative(realRoot, after);
		// A parent-traversal segment, not a name such as `..cache` that starts with two dots.
		const escapes =
			rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
		if (after !== before || escapes) return null;
		return entries;
	} catch {
		return null;
	}
}

/** Each file and the folders above it, capped. */
export function withFolders(files: string[], cap: number): FileList {
	const folders = new Set<string>();
	for (const f of files) {
		const parts = f.split("/");
		for (let i = 1; i < parts.length; i++)
			folders.add(`${parts.slice(0, i).join("/")}/`);
	}
	const all = [...folders, ...files];
	return { paths: all.slice(0, cap), truncated: all.length > cap };
}

/** The file list of one root, cached for FILE_LIST_TTL_MS (#1024). */
export class FileLister {
	private readonly cache = new Map<string, { at: number; list: FileList }>();

	constructor(
		private readonly cap = FILE_LIST_CAP,
		private readonly now: () => number = clock.now,
		private readonly dirCap = DIR_WALK_CAP,
	) {}

	async list(root: string): Promise<FileList> {
		const hit = this.cache.get(root);
		if (hit && this.now() - hit.at < FILE_LIST_TTL_MS) return hit.list;
		const tracked = await gitFiles(root);
		// Not cached: the next keystroke asks git again.
		if (tracked === "timed-out")
			return { paths: [], truncated: false, timedOut: true };
		const walked = tracked ? null : await walk(root, this.cap, this.dirCap);
		const listed = withFolders(tracked ?? walked?.files ?? [], this.cap);
		const list = {
			...listed,
			truncated: listed.truncated || !!walked?.truncated,
		};
		this.cache.set(root, { at: this.now(), list });
		if (this.cache.size > 50) {
			const first = this.cache.keys().next().value;
			if (first) this.cache.delete(first);
		}
		return list;
	}
}
