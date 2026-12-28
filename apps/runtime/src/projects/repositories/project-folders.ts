// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import type { BrowseFoldersResult } from "@prismalens/contracts";
import * as clock from "../../core/clock.js";
import { browseFolders } from "./folder-browser.js";

/** One scan's whole budget: a stalled drive or a huge tree ends it part way, never holds it. */
const SCAN_MS = 5000;
/** Folders a person never means as a project's repository, and that can hold thousands. */
const SKIP = new Set(["node_modules"]);

/**
 * What a folder's `.git` says: a repository with the git directory its worktrees share, a linked
 * worktree of one, a submodule, none, or gone. `unknown` is a read that failed or ran out of time.
 */
export type GitFolder =
	| { kind: "repository" | "worktree"; gitDir: string }
	| { kind: "submodule" | "none" | "gone" | "unknown" };

const absent = (e: unknown) =>
	["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException)?.code ?? "");

function within<T>(op: Promise<T>, ms: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	return Promise.race([
		op,
		new Promise<never>((_, reject) => {
			timer = clock.setTimeout(
				() => reject(new Error("timed out")),
				Math.max(ms, 0),
			);
		}),
	]).finally(() => clock.clearTimeout(timer));
}

const pointer = (text: string | null) =>
	text ? (/^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? null) : null;

async function readGitFolder(path: string): Promise<GitFolder> {
	const dotGit = join(path, ".git");
	const st = await lstat(dotGit).catch((e) => {
		if (absent(e)) return null;
		throw e;
	});
	if (!st) {
		const own = await lstat(path).catch((e) => {
			if (absent(e)) return null;
			throw e;
		});
		return { kind: own?.isDirectory() ? "none" : "gone" };
	}
	if (st.isDirectory())
		return { kind: "repository", gitDir: await realpath(dotGit) };
	if (!st.isFile()) return { kind: "none" };
	const target = pointer(await readFile(dotGit, "utf8"));
	if (!target) return { kind: "none" };
	const gitDir = resolve(path, target);
	const common = await readFile(join(gitDir, "commondir"), "utf8").catch(
		(e) => {
			if (absent(e)) return null;
			throw e;
		},
	);
	if (common !== null)
		return {
			kind: "worktree",
			gitDir: await realpath(resolve(gitDir, common.trim())),
		};
	// git keeps a submodule's directory under its superproject's `.git/modules`.
	if (/[\\/]\.git[\\/]modules[\\/]/.test(gitDir)) return { kind: "submodule" };
	return { kind: "repository", gitDir: await realpath(gitDir) };
}

/** `.git` reads still running, answered or not: each holds a slot until it settles (#1020). */
let outstanding = 0;
const MAX_READS = 2;
export const outstandingGitReads = () => outstanding;

export function gitFolder(path: string, ms = 3000): Promise<GitFolder> {
	if (outstanding >= MAX_READS) return Promise.resolve({ kind: "unknown" });
	outstanding++;
	const read = readGitFolder(path).finally(() => {
		outstanding--;
	});
	return within(read, ms).catch(() => ({ kind: "unknown" }));
}

export interface FoundRepository {
	path: string;
	gitDir: string;
}

export interface FolderScan {
	root: "here" | "gone" | "unknown";
	found: FoundRepository[];
	/** Every folder in reach was read; otherwise something may be missing from `found`. */
	complete: boolean;
}

/**
 * The git repositories in `root`, down to two folders below it: the folder itself when it is one,
 * else each clone inside. Links, linked worktrees and submodules are not projects' repositories.
 * Reads folder names and `.git` only; nothing is run or fetched.
 */
export async function scanFolder(
	root: string,
	opts: {
		ms?: number;
		browse?: (
			path: string,
			o: { readMs: number },
		) => Promise<BrowseFoldersResult>;
	} = {},
): Promise<FolderScan> {
	const deadline = clock.now() + (opts.ms ?? SCAN_MS);
	const left = () => deadline - clock.now();
	const browse = opts.browse ?? browseFolders;
	const found: FoundRepository[] = [];
	let complete = true;

	const self = await gitFolder(root, Math.min(left(), 3000));
	if (self.kind === "gone") return { root: "gone", found, complete };
	if (self.kind === "unknown")
		return { root: "unknown", found, complete: false };
	// A project added at a linked worktree or a submodule is still that folder's repository.
	if (self.kind !== "none") {
		const gitDir = "gitDir" in self ? self.gitDir : join(root, ".git");
		return { root: "here", found: [{ path: root, gitDir }], complete };
	}

	const visit = async (folder: string, depth: number): Promise<void> => {
		if (left() <= 0) {
			complete = false;
			return;
		}
		const at = await browse(folder, { readMs: left() });
		if (!at.ok) {
			complete = false;
			return;
		}
		if (at.truncated) complete = false;
		for (const e of at.entries) {
			if (SKIP.has(e.name)) continue;
			if (left() <= 0) {
				complete = false;
				return;
			}
			if (e.git) {
				const git = await gitFolder(e.path, left());
				if (git.kind === "repository")
					found.push({ path: e.path, gitDir: git.gitDir });
				else if (git.kind === "unknown") complete = false;
			} else if (depth < 2 && !e.hidden) await visit(e.path, depth + 1);
		}
	};
	await visit(root, 1);
	return { root: "here", found, complete };
}

/** `path` below `root` with `/` between folders, `""` for the root itself, null outside it. */
export function below(root: string, path: string): string | null {
	const rel = relative(root, path);
	if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
		return null;
	return rel.split(sep).join("/");
}

/** One folder name safe on every system, and never one an agent reads as its own configuration. */
function segment(name: string): string {
	// Windows forbids these and control characters in a name.
	const safe = Array.from(name, (c) =>
		c.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(c) ? "-" : c,
	)
		.join("")
		.replace(/^\.+/, "")
		.slice(0, 80)
		.replace(/[. ]+$/, "");
	if (!safe) return "repo";
	return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

/**
 * Where a repository's worktree goes inside a thread's folder: its own place in the project, else
 * its name, numbered until it neither equals, holds nor sits inside one already taken.
 */
export function destinationFor(
	rel: string | null,
	path: string,
	taken: readonly string[],
): string {
	const clash = (d: string) => {
		const a = d.toLowerCase();
		return taken.some((t) => {
			const b = t.toLowerCase();
			return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
		});
	};
	const own = rel ? rel.split("/").map(segment).join("/") : null;
	if (own && !clash(own)) return own;
	const name = segment(basename(path));
	if (!clash(name)) return name;
	for (let n = 2; ; n++) if (!clash(`${name}-${n}`)) return `${name}-${n}`;
}

/**
 * Linked worktrees of `gitDir` whose `.git` no longer leads back to it, from git's own list, so
 * one made before PrismaLens recorded its project counts too. A worktree listed under
 * `moved.from` and not there any more is looked for at the same place under `moved.to`.
 */
export async function strayWorktrees(
	gitDir: string,
	moved?: { from: string; to: string },
): Promise<string[]> {
	const list = join(gitDir, "worktrees");
	const names = await readdir(list).catch((e) => {
		if (absent(e)) return [];
		throw e;
	});
	const stray: string[] = [];
	for (const name of names) {
		const entry = join(list, name);
		const listed = (
			await readFile(join(entry, "gitdir"), "utf8").catch(() => null)
		)?.trim();
		if (!listed) continue;
		let dir = dirname(resolve(entry, listed));
		if (moved && !(await exists(dir))) {
			const rel = below(moved.from, dir);
			if (rel !== null)
				dir = rel ? join(moved.to, ...rel.split("/")) : moved.to;
		}
		const target = pointer(
			await readFile(join(dir, ".git"), "utf8").catch(() => null),
		);
		// A worktree whose folder is gone is git's to prune, not to repair.
		if (!target) continue;
		const at = await realpath(resolve(dir, target)).catch(() => null);
		if (at !== (await realpath(entry))) stray.push(dir);
	}
	return stray;
}

const exists = (path: string) =>
	lstat(path).then(
		() => true,
		(e) => {
			if (absent(e)) return false;
			throw e;
		},
	);
