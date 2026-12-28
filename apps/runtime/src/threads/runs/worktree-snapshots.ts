// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Snapshots of a thread's worktree as commits in a store of PrismaLens's own (#1101 category 16).
 * The store reads the workspace's objects through alternates and writes only to itself: the
 * user's repository, refs and index are never written. Only paths `linkedPath` passes are added.
 */
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import {
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
	CommitShaSchema,
	isSafeRepoPath,
	type RunWorkspace,
	WORKTREE_FILE_MAX_BYTES,
	WORKTREE_MAX_FILES,
} from "@prismalens/wire";
import { copyIndex } from "../../agents/harness/copy-index.js";
import { spawnGit } from "../../agents/harness/git-spawn.js";
import * as clock from "../../host/clock.js";
import { rename, rm } from "../../host/config/held-files.js";
import { homeTree } from "../../host/config/index.js";
import {
	baseEnv,
	gitPaths,
	linkedPath,
	MAX_REFUSED,
	objectsOf,
	recordedRoot,
	repoConfig,
	samePath,
	sameState,
} from "./worktree-changes.js";
import { filteredBy, filteredStates } from "./worktree-filters.js";

export { sameState };

const GIT_TIMEOUT_MS = 60_000;
/** All untracked files a snapshot takes, together. */
export const SNAPSHOT_UNTRACKED_MAX_BYTES = 50 * 1024 * 1024;
/** "Now" snapshots closer together than this are one. */
const COALESCE_MS = 2_000;
export const TURN_REF = "refs/pl/turn";
export const REVERT_REF = "refs/pl/revert";
/** A rewind, undo or restore writes only under `refs/pl/op/<op>/` (#1193). */
export const OP_REF = "refs/pl/op";
const NOTE = "PrismaLens snapshot";

type Repo = RunWorkspace["repos"][number];

export type StoreRefusal =
	| "removed"
	| "not-a-workspace"
	| "commit-gone"
	| "too-many-links"
	| "unsupported";

export class SnapshotUnavailable extends Error {
	constructor(readonly reason: StoreRefusal) {
		super(`Snapshot unavailable: ${reason}`);
	}
}

/** `H/data/snapshots/<runId>`, refusing an id that would resolve anywhere else. */
export function snapshotsDirFor(runId: string): string {
	if (!/^[A-Za-z0-9_-]+$/.test(runId))
		throw new Error(`Invalid run id for snapshots: ${runId}`);
	return join(homeTree.snapshots(), runId);
}

interface GitOpts {
	/** Run against the worktree and an index: ours unless `index` names another. */
	work?: boolean;
	index?: string;
	input?: string;
	/** Pathspecs with magic (`:(exclude)`) need literal pathspecs off. */
	magic?: boolean;
	signal?: AbortSignal;
}

export interface SnapshotStore {
	gitDir: string;
	root: string;
	repo: Repo;
	/** The locations the workspace was recorded under, re-checked before each write. */
	roots: readonly string[];
	/** The checkout's `core.fileMode` and clean filters. */
	fileMode: boolean;
	filters: ReadonlySet<string>;
	git: (args: string[], o?: GitOpts) => Promise<string>;
}

const locks = new Map<string, Promise<unknown>>();

/** One snapshot or mutation at a time per store: they share its index and its refs. */
export function withStoreLock<T>(gitDir: string, work: () => Promise<T>) {
	const next = (locks.get(gitDir) ?? Promise.resolve())
		.catch(() => {})
		.then(work);
	locks.set(
		gitDir,
		next.catch(() => {}),
	);
	return next;
}

const exists = async (p: string) => !!(await lstat(p).catch(() => null));

async function inWorktree(root: string, args: string[]): Promise<string> {
	return (
		await spawnGit(args, {
			cwd: root,
			timeoutMs: GIT_TIMEOUT_MS,
			env: baseEnv(),
		})
	).stdout.trim();
}

/** Writes a store file whole and only when it changed: git may be reading the store for another caller. */
async function putFile(path: string, content: string | Buffer): Promise<void> {
	const now = await readFile(path).catch(() => null);
	if (now?.equals(Buffer.from(content))) return;
	const temp = `${path}.${randomUUID()}`;
	try {
		await writeFile(temp, content, { flag: "wx" });
		await rename(temp, path);
	} catch (e) {
		await rm(temp, { force: true }).catch(() => {});
		throw e;
	}
}

/** Opens (and on first use makes) the store for one repo of the run. */
export async function openStore(
	runId: string,
	repoIndex: number,
	repo: Repo,
	roots: readonly string[],
): Promise<SnapshotStore> {
	if (!isAbsolute(repo.dir)) throw new SnapshotUnavailable("not-a-workspace");
	const st = await lstat(repo.dir).catch(() => null);
	if (!st) throw new SnapshotUnavailable("removed");
	if (st.isSymbolicLink() || !st.isDirectory())
		throw new SnapshotUnavailable("not-a-workspace");
	if (!CommitShaSchema.safeParse(repo.head).success)
		throw new SnapshotUnavailable("commit-gone");
	const root = await recordedRoot(repo.dir, roots);
	if (!root) throw new SnapshotUnavailable("not-a-workspace");
	const objects = await objectsOf(root);
	if (!objects) throw new SnapshotUnavailable("not-a-workspace");
	// Each open reads cached config: a git process only when a config file changed (#1154).
	const [config, globalIgnore] = await Promise.all([
		repoConfig(root),
		hostIgnoreFile(),
	]);
	// A sparse checkout's absent files would read as deletions.
	if (config.sparse) throw new SnapshotUnavailable("unsupported");
	// `info/` is shared by every worktree of the repo, as git's `--git-path info/exclude` resolves it.
	const info = join(dirname(objects), "info");
	const gitDir = join(snapshotsDirFor(runId), `${repoIndex}.git`);
	if (!(await exists(join(gitDir, "HEAD")))) {
		await mkdir(join(gitDir, "objects", "info"), { recursive: true });
		await mkdir(join(gitDir, "refs", "heads"), { recursive: true });
		await putFile(join(gitDir, "empty"), "");
		await putFile(join(gitDir, "HEAD"), "ref: refs/heads/snapshots\n");
	}
	const q = (p: string) => JSON.stringify(p.replaceAll("\\", "/"));
	const empty = join(gitDir, "empty");
	// The workspace's own excludes and attributes become ours; the host's global ignore file is the user's.
	await mkdir(join(gitDir, "info"), { recursive: true });
	for (const name of ["exclude", "attributes"])
		await putFile(
			join(gitDir, "info", name),
			await readFile(join(info, name)).catch(() => ""),
		);
	// Checked on each open: a workspace recreated at the same path brings its own objects.
	await putFile(
		join(gitDir, "config"),
		`${config.mirrored}\tfsync = objects,reference\n\tattributesFile = ${q(empty)}\n\texcludesFile = ${q(
			globalIgnore ?? empty,
		)}\n\thooksPath = ${q(empty)}\n[gc]\n\tauto = 0\n`,
	);
	await putFile(join(gitDir, "objects", "info", "alternates"), `${objects}\n`);
	const env = {
		...baseEnv(),
		GIT_DIR: gitDir,
		GIT_AUTHOR_NAME: "PrismaLens",
		GIT_AUTHOR_EMAIL: "snapshots@prismalens.invalid",
		GIT_COMMITTER_NAME: "PrismaLens",
		GIT_COMMITTER_EMAIL: "snapshots@prismalens.invalid",
	};
	const store: SnapshotStore = {
		gitDir,
		root,
		repo,
		roots,
		fileMode: config.fileMode,
		filters: config.filters,
		git: async (args, o = {}) => {
			const over: Record<string, string> = o.work
				? {
						...env,
						GIT_WORK_TREE: root,
						GIT_INDEX_FILE: o.index ?? join(gitDir, "index"),
					}
				: o.index
					? { ...env, GIT_INDEX_FILE: o.index }
					: env;
			const r = await spawnGit(["--no-replace-objects", ...args], {
				cwd: o.work ? root : gitDir,
				timeoutMs: GIT_TIMEOUT_MS,
				env: o.magic ? { ...over, GIT_LITERAL_PATHSPECS: "0" } : over,
				...(o.input !== undefined ? { input: o.input } : {}),
				...(o.signal ? { signal: o.signal } : {}),
			});
			return r.stdout;
		},
	};
	return store;
}

let hostIgnore: { stamp: string; path: Promise<string> } | null = null;

/**
 * The host user's global ignore file. The candidate path is read again only when a global config
 * file changed; whether a file is there is asked on every call, as the file can appear or go.
 */
async function hostIgnoreFile(): Promise<string | null> {
	const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
	const stamp = [join(homedir(), ".gitconfig"), join(xdg, "git", "config")]
		.map((f) => `${f}@${statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? -1}`)
		.join(" ");
	if (hostIgnore?.stamp !== stamp)
		hostIgnore = { stamp, path: readHostIgnorePath() };
	const path = await hostIgnore.path;
	return (await exists(path)) ? path : null;
}

/** `core.excludesFile`, else git's default path. */
async function readHostIgnorePath(): Promise<string> {
	const set = await spawnGit(
		["config", "--global", "--path", "--get", "core.excludesFile"],
		{ timeoutMs: GIT_TIMEOUT_MS, env: { ...baseEnv(), GIT_CONFIG_GLOBAL: "" } },
	)
		.then((r) => r.stdout.trim())
		.catch(() => "");
	const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
	return set && isAbsolute(set) ? set : join(xdg, "git", "ignore");
}

/** The worktree's HEAD commit. */
export async function worktreeHead(store: SnapshotStore): Promise<string> {
	const sha = await inWorktree(store.root, [
		"rev-parse",
		"--verify",
		"HEAD^{commit}",
	]).catch(() => "");
	if (!CommitShaSchema.safeParse(sha).success)
		throw new SnapshotUnavailable("commit-gone");
	return sha;
}

/** The workspace still resolves to the folder the store opened; a swapped link fails. */
export async function sameRoot(store: SnapshotStore): Promise<void> {
	const again = await recordedRoot(store.repo.dir, store.roots);
	if (!again || !samePath(again, store.root))
		throw new SnapshotUnavailable("not-a-workspace");
}

export interface Snapshot {
	commit: string;
	/** The worktree's HEAD, the snapshot commit's parent. */
	head: string;
	/** Paths left out: a link on the way, a special or hard-linked file, a nested repository, or too large. */
	skipped: string[];
}

/** One list of paths from a snapshot's note; empty for a commit that is not a snapshot. */
function notedPaths(message: string, key: "skipped" | "filtered"): string[] {
	const m = /\n\n(\{[\s\S]*\})\s*$/.exec(message);
	try {
		const v = (m ? JSON.parse(m[1] as string) : {}) as Record<string, unknown>;
		const paths = v[key];
		return Array.isArray(paths)
			? paths.filter((p): p is string => typeof p === "string")
			: [];
	} catch {
		return [];
	}
}

export const skippedOf = (message: string) => notedPaths(message, "skipped");

/** The paths a snapshot holds by Git's view of them, not by their bytes: never a state to write. */
export const filteredOf = (message: string) => notedPaths(message, "filtered");

const zsplit = (s: string) => s.split("\0").filter(Boolean);

/**
 * The worktree as it is now: tracked changes and untracked files that pass the checks,
 * ignored ones left out, as a commit whose parent is HEAD. Callers hold the store's lock.
 */
export async function takeSnapshot(
	store: SnapshotStore,
	o: { ref?: string; signal?: AbortSignal } = {},
): Promise<Snapshot> {
	if (!o.signal) return captureSnapshot(store, o);
	o.signal.throwIfAborted();
	// A killed Git process can leave its index lock behind (#1370).
	const index = await scratchIndex(store.gitDir);
	try {
		return await captureSnapshot(store, o, index.path);
	} finally {
		await index.done();
	}
}

async function captureSnapshot(
	store: SnapshotStore,
	o: { ref?: string; signal?: AbortSignal },
	index?: string,
): Promise<Snapshot> {
	const signal = o.signal;
	const work = {
		work: true,
		...(signal ? { signal } : {}),
		...(index ? { index } : {}),
	};
	const head = await worktreeHead(store);
	// Ours from HEAD's tree, never a copy of the worktree's index; read again when HEAD moves,
	// or a file the agent committed would count as untracked (and a large one be skipped).
	const savedIndex = join(store.gitDir, "index");
	const baseFile = join(store.gitDir, "pl-index-base");
	const base = (await readFile(baseFile, "utf8").catch(() => "")).trim();
	if (base === head && (await exists(savedIndex))) {
		// Git compares entry mtimes with the index mtime to detect racily clean files.
		if (index) await copyIndex(savedIndex, index);
	} else {
		await store.git(["read-tree", head], work);
		// A fresh index holds no stats, so every tracked file would read as changed and be added
		// again. Exits 1 when a file does differ; the reads below find those.
		await store.git(["update-index", "-q", "--refresh"], work).catch(() => {});
		signal?.throwIfAborted();
		if (!index) await writeFile(baseFile, `${head}\n`);
	}
	const [changed, others, extras] = await Promise.all([
		store
			.git(["diff-files", "--name-only", "-z", "--ignore-submodules=all"], work)
			.then(zsplit),
		store
			.git(["ls-files", "-z", "--others", "--exclude-standard"], work)
			.then(zsplit),
		// Entries a past snapshot added that HEAD does not track.
		store
			.git(
				[
					"diff-index",
					"--cached",
					"--name-only",
					"--diff-filter=A",
					"-z",
					head,
				],
				work,
			)
			.then(zsplit),
	]);
	const skipped: string[] = [];
	const drop = new Set<string>();
	const extraSet = new Set(extras);
	const [ignored, filtered] = await Promise.all([
		extras.length
			? store
					// check-ignore refuses literal pathspecs: with them on it failed, and nothing was dropped.
					.git(["check-ignore", "-z", "--stdin", "--no-index"], {
						...work,
						input: `${extras.join("\0")}\0`,
						magic: true,
					})
					.then(zsplit, () => [])
			: [],
		filteredBy((args, x) => store.git(args, { ...work, ...x }), store.filters, [
			...changed,
			...others,
		]),
	]);
	for (const p of ignored) drop.add(p);
	/** Set from Git's view of them, never from their bytes. */
	const opaque = new Map<string, string>();
	const take: string[] = [];
	for (const path of changed) {
		if (!isSafeRepoPath(path) || (await linkedPath(store.root, path))) {
			skipped.push(path);
			if (extraSet.has(path)) drop.add(path);
			continue;
		}
		const driver = filtered.get(path);
		if (driver !== undefined) {
			if (!drop.has(path)) opaque.set(path, driver);
			continue;
		}
		if (extraSet.has(path) && !drop.has(path)) {
			const st = await lstat(join(store.root, path)).catch(() => null);
			if (st && st.size > WORKTREE_FILE_MAX_BYTES) {
				skipped.push(path);
				drop.add(path);
				continue;
			}
		}
		if (!drop.has(path)) take.push(path);
	}
	let bytes = 0;
	let count = 0;
	for (const path of others) {
		if (path.endsWith("/") || !isSafeRepoPath(path)) {
			skipped.push(path.replace(/\/$/, ""));
			continue;
		}
		if (await linkedPath(store.root, path)) {
			skipped.push(path);
			continue;
		}
		const driver = filtered.get(path);
		if (driver !== undefined && count < WORKTREE_MAX_FILES) {
			count++;
			opaque.set(path, driver);
			continue;
		}
		const st = await lstat(join(store.root, path)).catch(() => null);
		if (!st) continue;
		if (
			st.size > WORKTREE_FILE_MAX_BYTES ||
			bytes + st.size > SNAPSHOT_UNTRACKED_MAX_BYTES ||
			count >= WORKTREE_MAX_FILES
		) {
			skipped.push(path);
			continue;
		}
		bytes += st.size;
		count++;
		take.push(path);
	}
	if (skipped.length > MAX_REFUSED)
		throw new SnapshotUnavailable("too-many-links");
	if (drop.size)
		await store.git(
			[
				"rm",
				"--cached",
				"-q",
				"--ignore-unmatch",
				"--pathspec-from-file=-",
				"--pathspec-file-nul",
			],
			{ ...work, input: `${[...drop].join("\0")}\0` },
		);
	// Checked again right before git reads content, as worktree-changes.ts does (#1020).
	await sameRoot(store);
	if (take.length)
		await store.git(
			["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
			{ ...work, input: `${take.join("\0")}\0` },
		);
	const states = await filteredStates(
		(args, x) => store.git(args, { ...work, ...x }),
		{
			root: store.root,
			index: (await gitPaths(store.root))?.index ?? null,
			parent: store.gitDir,
			paths: opaque,
			fileMode: store.fileMode,
			write: true,
			...(signal ? { signal } : {}),
		},
	);
	await setEntries(store, states, work);
	if (!store.fileMode && others.length) await keepModes(store, head, work);
	const tree = (await store.git(["write-tree"], work)).trim();
	const commit = (
		await store.git(["commit-tree", tree, "-p", head, "-F", "-"], {
			input: `${NOTE}\n\n${JSON.stringify({ skipped, filtered: [...opaque.keys()] })}\n`,
			signal,
		})
	).trim();
	// Keep the last captured entries for paths a later snapshot must skip (#1370).
	if (index && !signal?.aborted) {
		await rename(index, savedIndex);
		if (base !== head) await writeFile(baseFile, `${head}\n`);
	}
	// A snapshot that came too late is never published.
	if (o.ref && !signal?.aborted) await store.git(["update-ref", o.ref, commit]);
	return { commit, head, skipped };
}

/** Sets index entries to `mode blob` or `absent`, by one git process (#1154). */
export async function setEntries(
	store: SnapshotStore,
	states: ReadonlyMap<string, string>,
	o: GitOpts,
): Promise<void> {
	if (!states.size) return;
	const none = `0 ${"0".repeat(store.repo.head.length)}`;
	const rows = [...states].map(
		([p, s]) => `${s === "absent" ? none : s}\t${p}`,
	);
	await store.git(["update-index", "-z", "--index-info"], {
		...o,
		input: `${rows.join("\0")}\0`,
	});
}

/**
 * A file deleted and written again is added as 100644 where the disk holds no execute bit;
 * it keeps HEAD's mode, as it does in the checkout's own index.
 */
async function keepModes(store: SnapshotStore, head: string, o: GitOpts) {
	const f = (
		await store.git(
			["diff-index", "--cached", "--raw", "--diff-filter=M", "-z", head],
			o,
		)
	).split("\0");
	const states = new Map<string, string>();
	for (let i = 0; i + 1 < f.length; i += 2) {
		const m = /^:100755 100644 [0-9a-f]+ ([0-9a-f]+) M$/.exec(f[i] as string);
		if (m) states.set(f[i + 1] as string, `100755 ${m[1]}`);
	}
	await setEntries(store, states, o);
}

/** Fills a store's index when it has none for HEAD, so the next turn's snapshot reads only what changed. */
export function warmIndex(
	store: SnapshotStore,
	signal: AbortSignal,
): Promise<void> {
	return withStoreLock(store.gitDir, async () => {
		if (signal.aborted) return;
		const base = await readFile(
			join(store.gitDir, "pl-index-base"),
			"utf8",
		).catch(() => "");
		const warm =
			(await exists(join(store.gitDir, "index"))) &&
			base.trim() === (await worktreeHead(store));
		if (!warm) await takeSnapshot(store, { signal });
	});
}

const recent = new Map<string, { at: number; snap: Snapshot }>();

/** The files as they are now, reusing a snapshot under two seconds old. Holds the lock. */
export function nowSnapshot(store: SnapshotStore): Promise<Snapshot> {
	return withStoreLock(store.gitDir, () => nowUnderLock(store));
}

async function nowUnderLock(store: SnapshotStore): Promise<Snapshot> {
	const hit = recent.get(store.gitDir);
	if (hit && clock.now() - hit.at < COALESCE_MS) return hit.snap;
	const snap = await takeSnapshot(store);
	recent.set(store.gitDir, { at: clock.now(), snap });
	return snap;
}

/**
 * The files as they are now and the refs at that same moment: both read in one hold of the
 * lock, so a snapshot queued ahead is in both and none queued behind is in either (#1197).
 */
export function nowWithRefs(
	store: SnapshotStore,
): Promise<{ now: Snapshot; refs: StoreRefs }> {
	return withStoreLock(store.gitDir, async () => ({
		now: await nowUnderLock(store),
		refs: await storeRefs(store),
	}));
}

/** A snapshot just taken under the lock replaces the cached one. */
export function forgetNow(store: SnapshotStore) {
	recent.delete(store.gitDir);
}

export interface TurnSnapshot {
	seq: number;
	start: string | null;
	end: string | null;
}

export interface StoreRefs {
	/** The run's turns that have a snapshot, oldest first. */
	turns: TurnSnapshot[];
	/** Each rewind, undo and restore, with the objects its refs name. */
	ops: Map<string, Map<string, string>>;
	/** Reverts with a before and a target but no after: cut off mid-write. */
	interrupted: string[];
	redo?: string;
	pending?: string;
	/** Each undone turn and the reverts that undid it, oldest first; an undo of the revert drops it. */
	undone: Map<number, string[]>;
}

/** The store's turn and revert refs, read with one git process. */
export async function storeRefs(store: SnapshotStore): Promise<StoreRefs> {
	const out = await store.git([
		"for-each-ref",
		"--format=%(refname) %(objectname)",
		"refs/pl",
	]);
	const turns = new Map<number, TurnSnapshot>();
	const seen = new Map<string, Set<string>>();
	const ops: StoreRefs["ops"] = new Map();
	const undone: StoreRefs["undone"] = new Map();
	for (const line of out.split("\n")) {
		const o = /^refs\/pl\/op\/([0-9a-f-]{36})\/(\w+) ([0-9a-f]{40,64})$/.exec(
			line.trim(),
		);
		if (o) {
			const op = ops.get(o[1] as string) ?? new Map<string, string>();
			ops.set(o[1] as string, op.set(o[2] as string, o[3] as string));
			continue;
		}
		const t = /^refs\/pl\/turn\/(\d+)\/(start|end) ([0-9a-f]{40,64})$/.exec(
			line.trim(),
		);
		if (t) {
			const seq = Number(t[1]);
			const turn = turns.get(seq) ?? { seq, start: null, end: null };
			turn[t[2] as "start" | "end"] = t[3] as string;
			turns.set(seq, turn);
			continue;
		}
		const u = /^refs\/pl\/revert\/((?:turn-)?\d+)\/undid-(\d+) /.exec(
			line.trim(),
		);
		if (u) {
			const seq = Number(u[2]);
			undone.set(seq, [...(undone.get(seq) ?? []), u[1] as string].sort());
			continue;
		}
		const r =
			/^refs\/pl\/revert\/((?:turn-)?\d+)\/(before|target|after|pending|redo) /.exec(
				line.trim(),
			);
		if (!r) continue;
		const set = seen.get(r[1] as string) ?? new Set();
		set.add(r[2] as string);
		seen.set(r[1] as string, set);
	}
	return {
		turns: [...turns.values()].sort((a, b) => a.seq - b.seq),
		ops,
		undone,
		pending: [...seen].find(([, s]) => s.has("pending"))?.[0],
		redo: [...seen]
			.filter(([, s]) => s.has("redo"))
			.map(([id]) => id)
			.sort()
			.at(-1),
		interrupted: [...seen]
			.filter(
				([id, s]) =>
					s.has("pending") ||
					(!id.startsWith("turn-") &&
						s.has("before") &&
						s.has("target") &&
						!s.has("after")),
			)
			.map(([id]) => id),
	};
}

export async function turnSnapshots(
	store: SnapshotStore,
): Promise<TurnSnapshot[]> {
	return (await storeRefs(store)).turns;
}

export async function interruptedReverts(
	store: SnapshotStore,
): Promise<string[]> {
	return (await storeRefs(store)).interrupted;
}

/** Each path that differs between two commits and its state at each, gitlinks left out. */
export async function rawDiff(
	store: SnapshotStore,
	from: string,
	to: string,
): Promise<{ path: string; from: string; to: string }[]> {
	const f = (
		await store.git([
			"diff-tree",
			"-r",
			"--raw",
			"--no-abbrev",
			"--no-renames",
			"-z",
			"--ignore-submodules=all",
			from,
			to,
		])
	).split("\0");
	const out: { path: string; from: string; to: string }[] = [];
	for (let i = 0; i + 1 < f.length; i += 2) {
		const m = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) /.exec(f[i] as string);
		const path = f[i + 1] as string;
		if (!m || !isSafeRepoPath(path)) continue;
		const state = (mode: string, oid: string) =>
			mode === "000000" ? "absent" : `${mode} ${oid}`;
		const was = state(m[1] as string, m[3] as string);
		const is = state(m[2] as string, m[4] as string);
		if (!sameState(store, was, is)) out.push({ path, from: was, to: is });
	}
	return out;
}

/** Paths that differ between two commits, gitlinks left out. */
export async function changedPaths(
	store: SnapshotStore,
	from: string,
	to: string,
): Promise<string[]> {
	return (await rawDiff(store, from, to)).map((d) => d.path);
}

const PATHS_PER_CALL_CHARS = 16_000;

/** `mode blob` per path at a commit; a path the commit lacks maps to "absent". */
export async function statesAt(
	store: SnapshotStore,
	commit: string,
	paths: readonly string[],
): Promise<Map<string, string>> {
	const out = new Map<string, string>(paths.map((p) => [p, "absent"]));
	// Windows caps a command line at 32k characters: a big diff's paths go in batches.
	const batches: string[][] = [];
	let size = Number.POSITIVE_INFINITY;
	for (const p of paths) {
		if (size + p.length > PATHS_PER_CALL_CHARS) {
			batches.push([]);
			size = 0;
		}
		batches.at(-1)?.push(p);
		size += p.length + 3;
	}
	for (const batch of batches) {
		const listed = await store.git([
			"ls-tree",
			"-r",
			"-z",
			"--full-tree",
			commit,
			"--",
			...batch,
		]);
		for (const row of zsplit(listed)) {
			const m = /^(\d{6}) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(row);
			if (m && out.has(m[4] as string))
				out.set(m[4] as string, `${m[1]} ${m[3]}`);
		}
	}
	return out;
}

/** A throwaway index file, removed by `done`. */
export async function scratchIndex(parent = homeTree.tmp()): Promise<{
	path: string;
	done: () => Promise<void>;
}> {
	const dir = await mkdtemp(join(parent, "pl-index-"));
	return {
		path: join(dir, "index"),
		done: () => rm(dir, { recursive: true, force: true, maxRetries: 3 }),
	};
}

/** Every store under the snapshots dir, by thread id: boot reads their op refs, never a worktree (#1193). */
export async function snapshotStores(): Promise<
	{ runId: string; repoIndex: number; gitDir: string }[]
> {
	const root = homeTree.snapshots();
	const out: { runId: string; repoIndex: number; gitDir: string }[] = [];
	const runs = await readdir(root).catch(() => [] as string[]);
	for (const runId of runs) {
		if (!/^[A-Za-z0-9_-]+$/.test(runId)) continue;
		const repos = await readdir(join(root, runId)).catch(() => [] as string[]);
		for (const name of repos) {
			const m = /^(\d+)\.git$/.exec(name);
			if (m)
				out.push({
					runId,
					repoIndex: Number(m[1]),
					gitDir: join(root, runId, name),
				});
		}
	}
	return out;
}

/** git against a store alone, with no worktree: reading and writing its own refs. */
export async function storeGit(
	gitDir: string,
	args: string[],
	input?: string,
): Promise<string> {
	return (
		await spawnGit(["--no-replace-objects", ...args], {
			cwd: gitDir,
			timeoutMs: GIT_TIMEOUT_MS,
			env: { ...baseEnv(), GIT_DIR: gitDir },
			...(input !== undefined ? { input } : {}),
		})
	).stdout;
}
