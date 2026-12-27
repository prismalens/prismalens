// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A run's live worktree against the commit recorded at workspace creation (#1020).
 * Git runs on a throwaway GIT_DIR, index and config of ours, so nothing the agent writes in
 * the repo's config or attributes can name a program, and the repo's index is never written.
 * A plain untracked file is opened once for its line count: no-follow and non-blocking where the
 * platform has them, then checked on the open descriptor (a regular file, one link, 4 MB at most),
 * and read no further than 4 MB, so a swap to a link, a FIFO or a device cannot hang it (#1020).
 */
import { constants as fsConstants, mkdirSync, statSync } from "node:fs";
import { lstat, mkdtemp, open, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	CommitShaSchema,
	isSafeRepoPath,
	RUN_DIFF_MAX_BYTES,
	type RunWorkspace,
	WORKTREE_MAX_FILES,
	type WorktreeChanges,
	type WorktreeFile,
	type WorktreeRepoChanges,
} from "@prismalens/wire";
import { copyIndex } from "../../agents/harness/copy-index.js";
import { gitEnv } from "../../agents/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GitSpawnError,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import {
	borrowedPaths,
	worktreeRoots,
} from "../../agents/harness/run-worktree.js";
import * as clock from "../../host/clock.js";
import { rm, rmSync } from "../../host/config/held-files.js";
import { homeTree } from "../../host/config/index.js";
import { inBatches } from "../../host/in-batches.js";
import { changesBase } from "./changes-base.js";
import {
	type FilterGit,
	filteredBy,
	filteredStates,
} from "./worktree-filters.js";

const READ_TIMEOUT_MS = 30_000;
const NULL_FILE = "/dev/null";
/** Config keys copied from the repo so line endings and modes compare as checked out. */
const MIRRORED: Record<string, RegExp> = {
	"core.autocrlf": /^(true|false|input)$/,
	"core.eol": /^(lf|crlf|native)$/,
	"core.filemode": /^(true|false)$/,
	"core.symlinks": /^(true|false)$/,
	"core.ignorecase": /^(true|false)$/,
};

type Repo = RunWorkspace["repos"][number];

/** The process env every call here gets: no inherited config, prompts or locks. */
export function baseEnv(): Record<string, string> {
	return {
		...gitEnv({ source: "none" }),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_ATTR_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: NULL_FILE,
		GIT_LITERAL_PATHSPECS: "1",
		GIT_OPTIONAL_LOCKS: "0",
		GIT_NO_REPLACE_OBJECTS: "1",
	};
}

interface RepoConfig {
	/** The whitelisted values as a config file of ours. */
	mirrored: string;
	/** `core.sparseCheckout` from the repo's own config, as the checkout sees it. */
	sparse: boolean;
	/** False where the disk holds no execute bit (`core.fileMode`), as on Windows. */
	fileMode: boolean;
	/** The clean filters the checkout runs, by name; none is ever run here. */
	filters: ReadonlySet<string>;
}

/** Per worktree, while its repo and worktree config files are unchanged: a poll then starts no `git config`. */
const configCache = new Map<
	string,
	{ stamp: string; config: Promise<RepoConfig> }
>();

/** What the checkout's config says that a read here needs, from one `git config` (#1154). */
export async function repoConfig(dir: string): Promise<RepoConfig> {
	const paths = await gitPaths(dir);
	// `core.sparseCheckout` may sit in config.worktree, so its change must invalidate too (#1197).
	const stamp = paths
		? [join(paths.common, "config"), paths.worktreeConfig]
				.map((f) => statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? -1)
				.join(" ")
		: null;
	const hit = configCache.get(dir);
	if (hit && hit.stamp === stamp) return hit.config;
	const config = readRepoConfig(dir);
	if (stamp !== null) {
		const entry = { stamp, config };
		configCache.set(dir, entry);
		// A failed read is not a config: the next call asks git again.
		config.catch(() => {
			if (configCache.get(dir) === entry) configCache.delete(dir);
		});
	}
	return config;
}

const CONFIG_KEYS =
	/^core\.(autocrlf|eol|filemode|symlinks|ignorecase|sparsecheckout)$|^filter\..+\.(clean|process)$/;

async function readRepoConfig(dir: string): Promise<RepoConfig> {
	// quotePath off: patch headers carry raw paths, as the -z file lists do (#1020).
	const lines = [
		"[core]",
		"\trepositoryformatversion = 0",
		"\tbare = false",
		"\tquotePath = false",
	];
	// The checkout used the host's system and global values too (Git for Windows sets
	// core.autocrlf in its system config); repo-only reads count every line of a CRLF file.
	const env: Record<string, string> = {
		...baseEnv(),
		GIT_CONFIG_NOSYSTEM: "0",
	};
	delete env.GIT_CONFIG_GLOBAL;
	// Last value wins, as `git config --get` reads it; sparse counts only the repo's own scopes.
	const last = new Map<string, string>();
	let sparse = "";
	// Exit 1 is "no key matched": git's defaults. A timeout or any other failure throws, so it is
	// neither cached nor read as a checkout that is not sparse.
	const out = await spawnGit(
		["config", "--show-scope", "-z", "--get-regexp", CONFIG_KEYS.source],
		{ cwd: dir, timeoutMs: GIT_PROBE_TIMEOUT_MS, env },
	)
		.then((r) => r.stdout)
		.catch((e: unknown) => {
			if (e instanceof GitSpawnError && e.exitCode === 1 && !e.timedOut)
				return "";
			throw e;
		});
	// -z with --show-scope: `scope NUL key LF value NUL` per entry.
	const parts = out.split("\0");
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const scope = parts[i];
		const entry = parts[i + 1] as string;
		const nl = entry.indexOf("\n");
		// Git prints the section and variable in lower case; a filter's name keeps its case.
		const key = nl < 0 ? entry : entry.slice(0, nl);
		const value =
			nl < 0
				? ""
				: entry
						.slice(nl + 1)
						.trim()
						.toLowerCase();
		if (key === "core.sparsecheckout") {
			if (scope === "local" || scope === "worktree") sparse = value;
		} else last.set(key, value);
	}
	const filters = new Set<string>();
	for (const [key, value] of last) {
		const name = /^filter\.([\s\S]+)\.(?:clean|process)$/.exec(key)?.[1];
		if (name && value) filters.add(name);
	}
	for (const [key, ok] of Object.entries(MIRRORED)) {
		const value = last.get(key.toLowerCase());
		if (value !== undefined && ok.test(value))
			lines.push(`\t${key.slice(5)} = ${value}`);
	}
	return {
		mirrored: `${lines.join("\n")}\n`,
		sparse: sparse === "true",
		fileMode: last.get("core.filemode") !== "false",
		filters,
	};
}

/** A worktree's common git dir and its own `config.worktree` never move, so they are asked once; a miss is asked again. */
interface GitPaths {
	common: string;
	worktreeConfig: string;
	/** The checkout's own index. */
	index: string;
}
const gitPathsOf = new Map<string, GitPaths>();

export async function gitPaths(dir: string): Promise<GitPaths | null> {
	const known = gitPathsOf.get(dir);
	if (known) return known;
	try {
		const { stdout } = await spawnGit(
			[
				"rev-parse",
				"--path-format=absolute",
				"--git-common-dir",
				"--git-path",
				"config.worktree",
				"--git-path",
				"index",
			],
			{ cwd: dir, timeoutMs: GIT_PROBE_TIMEOUT_MS, env: baseEnv() },
		);
		const [common, worktreeConfig, index] = stdout
			.split("\n")
			.map((l) => l.trim());
		if (!common || !worktreeConfig || !index) return null;
		if (![common, worktreeConfig, index].every((p) => isAbsolute(p)))
			return null;
		const paths = { common, worktreeConfig, index };
		gitPathsOf.set(dir, paths);
		return paths;
	} catch {
		return null;
	}
}

async function commonDir(dir: string): Promise<string | null> {
	return (await gitPaths(dir))?.common ?? null;
}

/** The workspace's object store, read from the worktree without running anything in it. */
export async function objectsOf(dir: string): Promise<string | null> {
	const common = await commonDir(dir);
	return common ? join(common, "objects") : null;
}

/**
 * HEAD against its upstream, as `rev-list --left-right --count @{upstream}...HEAD`
 * reads it; null with no upstream. Resolving refs runs no program the repo config names.
 */
export async function upstreamCounts(
	dir: string,
): Promise<{ ahead: number; behind: number } | null> {
	try {
		const { stdout } = await spawnGit(
			[
				"--no-replace-objects",
				"rev-list",
				"--left-right",
				"--count",
				"@{upstream}...HEAD",
			],
			{ cwd: dir, timeoutMs: GIT_PROBE_TIMEOUT_MS, env: baseEnv() },
		);
		const m = /^(\d+)\s+(\d+)$/.exec(stdout.trim());
		return m ? { behind: Number(m[1]), ahead: Number(m[2]) } : null;
	} catch {
		return null;
	}
}

/** A GIT_DIR of our own: alternates to the workspace's objects, our config, an empty index. */
async function scratchRepo(objects: string, config: string): Promise<string> {
	const gitDir = await mkdtemp(join(homeTree.tmp(), "pl-changes-"));
	made.add(gitDir);
	mkdirSync(join(gitDir, "objects", "info"), { recursive: true });
	mkdirSync(join(gitDir, "refs", "heads"), { recursive: true });
	await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/scratch\n");
	await writeFile(
		join(gitDir, "objects", "info", "alternates"),
		`${objects}\n`,
	);
	// Unset, git falls back to the host's default attributes and ignore files (#1020).
	const empty = join(gitDir, "empty");
	await writeFile(empty, "");
	const quoted = JSON.stringify(empty.replaceAll("\\", "/"));
	await writeFile(
		join(gitDir, "config"),
		`${config}\tattributesFile = ${quoted}\n\texcludesFile = ${quoted}\n`,
	);
	return gitDir;
}

/**
 * One scratch GIT_DIR per workspace, head and mirrored config, kept between reads: its index
 * keeps git's stat cache, so a read after the first hashes only what changed, where a fresh
 * index hashed every tracked file each time (#1101 category 12, the diff's first content). A
 * new commit is a new head and a new index; uses of one are serialised, since refreshing the
 * stat cache writes the index.
 */
interface Scratch {
	gitDir: Promise<string>;
	turn: Promise<unknown>;
	used: number;
	memo: Memo;
}

/**
 * What a read of one kept index learned: its submodules (fixed per head) and, for a read
 * without the patch, the result and the fingerprint of the files it came from. A later read
 * whose changed and untracked files have the same names, sizes, times and modes reuses it.
 */
interface Memo {
	links?: string[];
	fingerprint?: string;
	result?: RepoRead;
}
type RepoRead = Extract<WorktreeRepoChanges, { state: "ok" }>;
const SCRATCH_MAX = 16;
const scratches = new Map<string, Scratch>();
// Kept dirs outlive a read; they go with the process.
const made = new Set<string>();
process.once("exit", () => {
	for (const dir of Array.from(made))
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// A dir already gone, or held open: the OS's temp cleaning takes it.
		}
});

async function dropScratch(key: string): Promise<void> {
	const s = scratches.get(key);
	if (!s) return;
	scratches.delete(key);
	await s.turn.catch(() => {});
	const dir = await s.gitDir.catch(() => null);
	if (!dir) return;
	made.delete(dir);
	await rm(dir, { recursive: true, force: true }).catch(() => {});
}

/** Runs `use` with the workspace's kept scratch GIT_DIR, after any use already running. */
async function withScratch<T>(
	root: string,
	head: string,
	objects: string,
	config: string,
	use: (gitDir: string, fresh: boolean, memo: Memo) => Promise<T>,
): Promise<T> {
	const key = [root, head, objects, config].join("\0");
	let s = scratches.get(key);
	const fresh = !s;
	if (!s) {
		// The same workspace at another head is a superseded commit: its index goes.
		for (const k of Array.from(scratches.keys()))
			if (k.startsWith(`${root}\0`)) void dropScratch(k);
		if (scratches.size >= SCRATCH_MAX) {
			const oldest = Array.from(scratches.entries()).sort(
				(a, b) => a[1].used - b[1].used,
			)[0];
			if (oldest) void dropScratch(oldest[0]);
		}
		s = {
			gitDir: scratchRepo(objects, config),
			turn: Promise.resolve(),
			used: clock.now(),
			memo: {},
		};
		scratches.set(key, s);
	}
	s.used = clock.now();
	const mine = s;
	const run = mine.turn.then(async () => {
		const dir = await mine.gitDir;
		if (fresh || (await lstat(dir).catch(() => null))?.isDirectory())
			return use(dir, fresh, mine.memo);
		made.delete(dir);
		mine.gitDir = scratchRepo(objects, config);
		mine.memo = {};
		return use(await mine.gitDir, true, mine.memo);
	});
	mine.turn = run.catch(() => {});
	try {
		return await run;
	} catch (e) {
		// A failed read leaves no index to trust: the next read starts over.
		if (scratches.get(key) === mine) void dropScratch(key);
		throw e;
	}
}

export function numstat(
	out: string,
): Map<string, [number | null, number | null]> {
	const counts = new Map<string, [number | null, number | null]>();
	for (const part of out.split("\0")) {
		const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(part);
		if (!m) continue;
		const [, a, d, path] = m as unknown as [string, string, string, string];
		counts.set(path, [
			a === "-" ? null : Number(a),
			d === "-" ? null : Number(d),
		]);
	}
	return counts;
}

export function nameStatus(out: string): { path: string; code: string }[] {
	const parts = out.split("\0").filter(Boolean);
	const rows: { path: string; code: string }[] = [];
	for (let i = 0; i + 1 < parts.length; i += 2)
		rows.push({ code: parts[i] as string, path: parts[i + 1] as string });
	return rows;
}

export const samePath = (a: string, b: string) =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * The workspace's real path, only when it is the path the server recorded under one of its
 * locations and neither the location nor any folder below it down to the workspace is a link.
 */
export async function recordedRoot(
	dir: string,
	roots: readonly string[],
): Promise<string | null> {
	const want = resolve(dir);
	for (const r of roots) {
		const base = resolve(r);
		const rel = relative(base, want);
		if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
			continue;
		let at = base;
		for (const part of ["", ...rel.split(sep)]) {
			at = part ? join(at, part) : at;
			const st = await lstat(at).catch(() => null);
			if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
		}
		const [realBase, real] = await Promise.all([
			realpath(base).catch(() => null),
			realpath(want).catch(() => null),
		]);
		return realBase && real && samePath(real, join(realBase, rel))
			? real
			: null;
	}
	return null;
}

/**
 * Whether two `mode blob` states are one: where the disk holds no execute bit, a mode read from
 * it says nothing, so only the content counts.
 */
export function sameState(
	on: { fileMode: boolean },
	a: string | undefined,
	b: string | undefined,
): boolean {
	if (a === b) return true;
	if (on.fileMode) return false;
	const bare = (s: string | undefined) => s?.replace(/^100755 /, "100644 ");
	return bare(a) === bare(b);
}

/** More refused paths than this and no content is diffed at all. */
export const MAX_REFUSED = 200;

/**
 * Whether git must not open this changed path: a link on its way, a special file (device,
 * fifo, socket) at the end, or a regular file with another hard link. A path gone from disk is a deletion, diffed from the object store.
 */
export async function linkedPath(root: string, path: string): Promise<boolean> {
	if (!isSafeRepoPath(path)) return true;
	let at = root;
	const parts = path.split("/");
	for (const [i, part] of parts.entries()) {
		at = join(at, part);
		const st = await lstat(at).catch(() => null);
		if (!st) return false;
		if (st.isSymbolicLink()) return true;
		if (i === parts.length - 1 && !st.isFile() && !st.isDirectory())
			return true;
		if (i === parts.length - 1 && st.isFile() && st.nlink > 1) return true;
	}
	return false;
}

/** The work's result, or null once the request's deadline passes first. */
function beforeDeadline<T>(work: Promise<T>, until: number): Promise<T | null> {
	const left = until - clock.now();
	if (left <= 0) return Promise.resolve(null);
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>((resolve) => {
		timer = clock.setTimeout(() => resolve(null), left);
	});
	return Promise.race([work, late]).finally(() => clock.clearTimeout(timer));
}

/** A new file past this is listed with no count, as a binary one is. */
export const UNTRACKED_COUNT_MAX_BYTES = 4 * 1024 * 1024;

/** A new file's lines as `git diff --numstat` counts them; null when git would show it as binary. */
export function newFileLines(buf: Buffer): number | null {
	if (buf.subarray(0, 8000).includes(0)) return null;
	if (buf.length === 0) return 0;
	let n = 0;
	for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
	return buf[buf.length - 1] === 10 ? n : n + 1;
}

/**
 * An untracked entry by name; a link on its path is told apart by metadata, never followed.
 * A plain new file counts its lines, so the summary's totals include it (#1101 category 16).
 */
async function untrackedEntry(
	root: string,
	path: string,
): Promise<WorktreeFile> {
	const entry = (
		status: WorktreeFile["status"],
		additions: number | null = null,
	): WorktreeFile => ({
		path,
		status,
		additions,
		deletions: additions === null ? null : 0,
	});
	if (!isSafeRepoPath(path)) return entry("link");
	let at = root;
	let size = Number.POSITIVE_INFINITY;
	for (const part of path.split("/")) {
		at = join(at, part);
		const st = await lstat(at).catch(() => null);
		if (!st || st.isSymbolicLink()) return entry("link");
		if (at === join(root, path) && st.isFile() && st.nlink > 1)
			return entry("link");
		if (at === join(root, path) && st.isFile()) size = st.size;
	}
	if (size > UNTRACKED_COUNT_MAX_BYTES) return entry("added");
	return entry("added", await countOpened(at));
}

/** Not on Windows: there the descriptor checks and the byte cap stand alone. */
const NO_FOLLOW = (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

/** The lines of what `at` opens as, when that is a plain file of one link and 4 MB at most; else null. */
async function countOpened(at: string): Promise<number | null> {
	const fh = await open(at, fsConstants.O_RDONLY | NO_FOLLOW).catch(() => null);
	if (!fh) return null;
	try {
		const st = await fh.stat();
		if (!st.isFile() || st.nlink !== 1 || st.size > UNTRACKED_COUNT_MAX_BYTES)
			return null;
		const buf = Buffer.alloc(Math.min(st.size, UNTRACKED_COUNT_MAX_BYTES));
		let got = 0;
		while (got < buf.length) {
			const { bytesRead } = await fh.read(buf, got, buf.length - got, got);
			if (bytesRead === 0) break;
			got += bytesRead;
		}
		return newFileLines(buf.subarray(0, got));
	} catch {
		return null;
	} finally {
		await fh.close().catch(() => {});
	}
}

/** Gitlinks of the base tree: listed by path, never opened. */
function submodules(out: string): string[] {
	return out
		.split("\0")
		.map((l) => /^160000 [0-9a-f]+ \d\t([\s\S]+)$/.exec(l)?.[1])
		.filter((p): p is string => !!p);
}

async function repoChanges(
	repo: Repo,
	roots: readonly string[],
	deadlineMs: number,
	withPatch = true,
): Promise<WorktreeRepoChanges> {
	const until = clock.now() + deadlineMs;
	const gone = (reason: "removed" | "not-a-workspace" | "commit-gone") =>
		({ state: "unavailable", repo: repo.name, reason }) as const;
	if (!isAbsolute(repo.dir)) return gone("not-a-workspace");
	const stat = await lstat(repo.dir).catch(() => null);
	if (!stat) return gone("removed");
	// A junction or symlink where the workspace was is not the workspace the server made.
	if (stat.isSymbolicLink() || !stat.isDirectory())
		return gone("not-a-workspace");
	if (!CommitShaSchema.safeParse(repo.head).success) return gone("commit-gone");
	const root = await recordedRoot(repo.dir, roots);
	if (!root) return gone("not-a-workspace");
	const objects = await objectsOf(root);
	if (!objects) return gone("not-a-workspace");
	const config = await repoConfig(root);
	// An unborn or unreadable HEAD has moved nowhere: the start commit stands.
	const head = await spawnGit(["rev-parse", "--verify", "HEAD^{commit}"], {
		cwd: root,
		timeoutMs: GIT_PROBE_TIMEOUT_MS,
		env: baseEnv(),
	}).then(
		(r) => r.stdout.trim(),
		() => repo.head,
	);
	const { commit: base } = await changesBase(root, repo, head, baseEnv());
	try {
		return await withScratch(
			root,
			base,
			objects,
			config.mirrored,
			(gitDir, fresh, memo) =>
				readRepo(
					repo,
					base,
					root,
					roots,
					gitDir,
					fresh,
					memo,
					until,
					withPatch,
					config,
				),
		);
	} catch (e) {
		if (e instanceof CommitGone) return gone("commit-gone");
		throw e;
	}
}

/** The head is not in the workspace's objects: no index can be read from it. */
class CommitGone extends Error {}

/** One repo's changes through its kept scratch GIT_DIR; `fresh` reads the head into its index first. */
async function readRepo(
	repo: Repo,
	/** Where the changes are measured from: `changesBase`. */
	base: string,
	root: string,
	roots: readonly string[],
	gitDir: string,
	fresh: boolean,
	memo: Memo,
	until: number,
	withPatch: boolean,
	config: RepoConfig,
): Promise<WorktreeRepoChanges> {
	const gone = (reason: "removed" | "not-a-workspace" | "commit-gone") =>
		({ state: "unavailable", repo: repo.name, reason }) as const;
	const env: Record<string, string> = {
		...baseEnv(),
		GIT_DIR: gitDir,
		GIT_WORK_TREE: root,
		GIT_INDEX_FILE: join(gitDir, "index"),
	};
	const git = (
		args: string[],
		timeoutMs = READ_TIMEOUT_MS,
		o: { index?: string; input?: string } = {},
	) =>
		spawnGit(["--no-replace-objects", ...args], {
			cwd: root,
			timeoutMs,
			env: o.index ? { ...env, GIT_INDEX_FILE: o.index } : env,
			...(o.input !== undefined ? { input: o.input } : {}),
		});
	{
		if (fresh) {
			try {
				await git(["read-tree", base]);
			} catch {
				throw new CommitGone();
			}
		}
		// Records the stat of each file whose content still matches, so this diff and the next
		// compare stat, not content. It exits 1 while files differ; the diff below reports them.
		await git(["update-index", "-q", "--refresh"]).catch(() => {});
		const diff = [
			"--no-ext-diff",
			"--no-textconv",
			"--ignore-submodules=all",
			"--no-renames",
			"--no-color",
			"--src-prefix=a/",
			"--dst-prefix=b/",
		];
		const [listed, links, others] = await Promise.all([
			git(["diff", "--name-status", "-z", ...diff]).then((r) =>
				nameStatus(r.stdout),
			),
			memo.links ??
				git(["ls-files", "-z", "-s"]).then((r) => submodules(r.stdout)),
			// Names only, within what is left of the deadline; a late listing says truncated.
			git(
				["ls-files", "-z", "--others", "--exclude-standard"],
				Math.max(1, until - clock.now()),
			)
				.then((r) => r.stdout.split("\0").filter(Boolean))
				.catch(() => null),
		]);
		memo.links = links;
		const filtered = await filteredView(root, gitDir, config, listed, (a, o) =>
			git(a, READ_TIMEOUT_MS, o).then((r) => r.stdout),
		);
		const statuses = listed.filter((x) => !filtered.same.has(x.path));
		// Names, sizes, times and modes of what differs: when unchanged, the last read holds.
		const stats =
			withPatch || others === null
				? null
				: await beforeDeadline(
						fingerprintOf(root, [
							...statuses.map((x) => x.path),
							...others.slice(0, WORKTREE_MAX_FILES),
						]),
						until,
					);
		// `git add` can settle a filtered file without touching it, so its blob counts too.
		const fingerprint =
			stats === null
				? null
				: `${stats}\n${JSON.stringify([...filtered.changed])}`;
		if (fingerprint !== null && memo.result && memo.fingerprint === fingerprint)
			return { ...memo.result, sync: await upstreamCounts(root) };
		const refused = new Set<string>();
		for (const { path } of statuses)
			if (await linkedPath(root, path)) refused.add(path);
		// Checked again right before git reads content. A swap in the moment between this
		// check and git's own open cannot be closed with path-based Node APIs (#1020).
		const again = await recordedRoot(repo.dir, roots);
		if (!again || !samePath(again, root)) return gone("not-a-workspace");
		const blocked = refused.size > MAX_REFUSED;
		// Hidden in a copy of the index, not named on the command line: Windows caps that at 32k (#1020).
		const hidden = [...refused, ...filtered.same, ...filtered.changed.keys()];
		const hiding = join(gitDir, "index-content");
		if (hidden.length && !blocked) {
			await copyIndex(join(gitDir, "index"), hiding);
			await git(
				["update-index", "--skip-worktree", "-z", "--stdin"],
				READ_TIMEOUT_MS,
				{ index: hiding, input: `${hidden.join("\0")}\0` },
			);
		}
		const content = (args: string[]) =>
			git(args, READ_TIMEOUT_MS, hidden.length ? { index: hiding } : {});
		const counts = blocked
			? new Map<string, [number | null, number | null]>()
			: await content(["diff", "--numstat", "-z", ...diff]).then((r) =>
					numstat(r.stdout),
				);
		const files: WorktreeFile[] = statuses.map(({ path, code }) => {
			if (refused.has(path))
				return { path, status: "link", additions: null, deletions: null };
			const [additions, deletions] = counts.get(path) ?? [null, null];
			return {
				path,
				status: code.startsWith("D") ? "deleted" : "modified",
				additions,
				deletions,
			};
		});
		for (const path of links)
			files.push({
				path,
				status: "submodule",
				additions: null,
				deletions: null,
			});
		let tracked = "";
		try {
			tracked = !withPatch
				? ""
				: blocked
					? "\0too-large"
					: (await content(["diff", ...diff])).stdout;
		} catch {
			tracked = "\0too-large";
		}
		let late = others === null;
		// Read a few at a time; the list keeps its order and stops at the first late entry.
		const entries = await inBatches(
			(others ?? []).slice(0, WORKTREE_MAX_FILES),
			UNTRACKED_AT_ONCE,
			(path): Promise<WorktreeFile | null> =>
				// A nested repository shows as its folder with a slash; it is never descended into.
				path.endsWith("/")
					? Promise.resolve({
							path: path.slice(0, -1),
							status: "submodule",
							additions: null,
							deletions: null,
						})
					: // Past the deadline no more reads start.
						clock.now() >= until
						? Promise.resolve(null)
						: beforeDeadline(untrackedEntry(root, path), until),
		);
		for (const one of entries) {
			if (!one) {
				late = true;
				break;
			}
			files.push(one);
		}
		const sync = await upstreamCounts(root);
		const tooLarge =
			tracked === "\0too-large" ||
			Buffer.byteLength(tracked) > RUN_DIFF_MAX_BYTES;
		const sum = (k: "additions" | "deletions") =>
			files.reduce((n, f) => n + (f[k] ?? 0), 0);
		const result: RepoRead = {
			state: "ok",
			repo: repo.name,
			base,
			branch: repo.branch,
			files,
			additions: sum("additions"),
			deletions: sum("deletions"),
			patch: tooLarge || !withPatch ? null : tracked,
			omitted: tooLarge ? "too-large" : withPatch ? null : "per-file",
			truncated: late || (others?.length ?? 0) > WORKTREE_MAX_FILES,
			sync,
		};
		if (fingerprint !== null && !late) {
			memo.fingerprint = fingerprint;
			memo.result = result;
		}
		return result;
	}
}

/**
 * The listed files a clean filter rewrites, by Git's view of them: `same` still hold the base's
 * blob, `changed` do not and are never diffed. A deleted or linked one is left to the caller.
 */
async function filteredView(
	root: string,
	gitDir: string,
	config: RepoConfig,
	listed: readonly { path: string; code: string }[],
	git: FilterGit,
): Promise<{ same: Set<string>; changed: Map<string, string> }> {
	const same = new Set<string>();
	const changed = new Map<string, string>();
	const paths = await filteredBy(
		git,
		config.filters,
		listed.filter((x) => !x.code.startsWith("D")).map((x) => x.path),
	);
	for (const p of [...paths.keys()])
		if (await linkedPath(root, p)) paths.delete(p);
	if (!paths.size) return { same, changed };
	const states = await filteredStates(git, {
		root,
		index: (await gitPaths(root))?.index ?? null,
		parent: gitDir,
		paths,
		fileMode: config.fileMode,
		write: false,
	});
	const base = new Map<string, string>();
	for (const row of (await git(["ls-files", "-s", "-z"])).split("\0")) {
		const m = /^(\d{6} [0-9a-f]+) \d\t([\s\S]+)$/.exec(row);
		if (m && paths.has(m[2] as string))
			base.set(m[2] as string, m[1] as string);
	}
	for (const [p, state] of states) {
		const was = base.get(p);
		if (sameState(config, state, was)) same.add(p);
		else if (state !== "absent") changed.set(p, state);
	}
	return { same, changed };
}

const UNTRACKED_AT_ONCE = 16;

/** Each path's size, modified time and mode under `root`, as one string; a gone path says so. */
async function fingerprintOf(
	root: string,
	paths: readonly string[],
): Promise<string> {
	const parts = await inBatches(paths, 64, async (path) => {
		const st = await lstat(join(root, path)).catch(() => null);
		return st
			? `${path}\t${st.size}\t${st.mtimeMs}\t${st.mode}`
			: `${path}\tgone`;
	});
	return parts.join("\n");
}

/** The folders a workspace's repositories may sit in: a borrowed checkout's own (#1024), else ours. */
export function changesRoots(
	workspace: RunWorkspace | null,
	roots?: readonly string[],
): readonly string[] {
	const borrowed = workspace ? borrowedPaths(workspace) : [];
	return borrowed.length
		? borrowed.map((path) => dirname(path))
		: (roots ?? worktreeRoots());
}

/** Each recorded repo of the run, in the order the workspace lists them. */
export async function readWorktreeChanges(
	workspace: RunWorkspace | null,
	opts: {
		roots?: readonly string[];
		deadlineMs?: number;
		patch?: "none";
	} = {},
): Promise<WorktreeChanges> {
	const repos: WorktreeRepoChanges[] = [];
	const roots = changesRoots(workspace, opts.roots);
	const deadlineMs = opts.deadlineMs ?? READ_TIMEOUT_MS;
	for (const repo of workspace?.repos ?? [])
		repos.push(
			await repoChanges(repo, roots, deadlineMs, opts.patch !== "none"),
		);
	return { repos };
}
