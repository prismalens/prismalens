// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Run workspaces (#918, #925). Policy is passed in and nothing is stored, except a
 * sidecar `<dir>.workspace.json` outside the checkout: project, lock, when kept.
 */
import { randomUUID } from "node:crypto";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	normalize,
	resolve,
	sep,
} from "node:path";
import { AgentHostError } from "../errors.js";
import { renameSync, rm, rmSync } from "../held-files.js";
import { personEnv } from "../own-env.js";
import {
	adminKey,
	branchAt,
	commonDirOf,
	type FetchCredential,
	git,
	gitEnv,
	gitOk,
	hasCommit,
	linkedGitDir,
	unblockedBranch,
} from "./git.js";
import {
	commandFor,
	type HookResult,
	type HookStep,
	type OsCommands,
	runHooks,
	SETUP_SILENCE_MS,
	TEARDOWN_CAP_MS,
} from "./hooks.js";
import { type Work, workWith } from "./work.js";

export {
	branchAt,
	type FetchCredential,
	gitChildEnv,
	gitEnv,
	unblockedBranch,
} from "./git.js";
export {
	commandFor,
	type HookResult,
	type HookStatus,
	type HookStep,
	type OsCommands,
	runHook,
	SETUP_SILENCE_MS,
	TEARDOWN_CAP_MS,
} from "./hooks.js";

export {
	isManagedMirror,
	MIRROR_CLONED,
	MIRROR_TIPS,
	mirrorHoldsWork,
} from "./mirror.js";
export type { Work } from "./work.js";

/** One time a workspace's setup and scripts ran, in order; `id` tells it from the next time. */
export interface SetupRun {
	id: string;
	results: HookResult[];
}

export interface Sidecar {
	id: string;
	project?: string;
	method: "worktree" | "clone";
	createdAt: string;
	lock?: string;
	/** When a turn's end kept it: the retention rule's clock, cleared while a turn runs. */
	keptAt?: string;
	/** Its setup ended, passed or failed; false until then. Absent from an earlier version's. */
	ready?: boolean;
	/** The first commit, which its source holds: commits after it may exist only here. */
	start?: string;
	/** The branch made for it in the source's repository. */
	branch?: string;
	/** What its setup did, outputs shortened. */
	setup?: SetupRun;
}

export const sidecarPath = (dir: string) => `${dir}.workspace.json`;

export function readSidecar(dir: string): Sidecar | null {
	try {
		return JSON.parse(readFileSync(sidecarPath(dir), "utf8")) as Sidecar;
	} catch {
		return null;
	}
}

export function writeSidecar(dir: string, data: Sidecar): void {
	// Renamed into place: a kill part way through never leaves half a file.
	const temp = `${sidecarPath(dir)}.tmp`;
	writeFileSync(temp, JSON.stringify(data, null, 2));
	renameSync(temp, sidecarPath(dir));
}

/** What deleting the workspace `dir` would lose, or null; throws when git cannot say. */
export const workIn = (
	dir: string,
	env: Record<string, string>,
	isOurs?: (path: string) => boolean,
): Promise<Work | null> => workWith(dir, env, readSidecar(dir), isOurs);

export type Retention =
	| { kind: "remove-unless-changed" }
	| { kind: "always-remove" }
	| { kind: "keep-days"; days: number }
	| { kind: "keep-until-resolved" };

export interface WorkspacePolicy {
	/** For a local repo; a remote source is always fetched into a fresh repository. */
	method: "worktree" | "clone";
	retention: Retention;
	/** Kept workspaces per project; the oldest beyond it are removed. Default 10. */
	keptPerProject?: number;
	setup?: OsCommands;
	teardown?: OsCommands;
	/** The user's scripts, in order: after `setup`, and after `teardown`. */
	scripts?: { made: readonly HookStep[]; removed: readonly HookStep[] };
	/** Paths relative to the repo root, typically ignored files such as `.env`, copied in from a local source. */
	copyIn?: readonly string[];
	submodules?: "skip" | "top-level" | "recursive";
	/** None leaves it on no branch. One nobody has checked out is taken up. One in use is numbered, or with `again` refused by git. */
	branch?: { name: string; again?: boolean };
}

export const DEFAULT_KEPT_PER_PROJECT = 10;

export type WorkspaceSource =
	| { kind: "local"; repo: string; commit: string }
	| {
			kind: "remote";
			url: string;
			head: string;
			/** Fetched too, so `git diff base head` and `git show base:path` work. */
			base?: string;
			/** Used only on the fetch's process env, never written to `.git/config`. */
			credential?: FetchCredential;
	  };

export interface WorkspaceOwner {
	parentDir: string;
	/** Entries this product owns start with it, e.g. `pl-`. */
	prefix: string;
	/** Lock reasons this product writes start with it, e.g. `prismalens run `. */
	lockPrefix: string;
}

export interface CreateWorkspaceInput extends WorkspaceOwner {
	id: string;
	/** Names the lock after the product's own run; `id` by default. */
	lockLabel?: string;
	project?: string;
	source: WorkspaceSource;
	policy: WorkspacePolicy;
	/** The env git and the hooks inherit; the host's by default. */
	env?: Readonly<Record<string, string | undefined>>;
	signal?: AbortSignal;
	onOutput?: (chunk: string) => void;
	setupSilenceMs?: number;
}

/** What the sidecar keeps of each output, for a thread that works in the folder later. */
const KEPT_OUTPUT = 4_000;

export interface Workspace {
	id: string;
	dir: string;
	method: "worktree" | "clone";
	head: string;
	base?: string;
	copied: string[];
	/** What its setup and scripts did; absent when none ran. */
	setup?: SetupRun;
	/** This attempt's lock reason; `releaseWorkspace`'s `onlyLock` takes it (#918). */
	lock: string;
}

export const REMOVED_REASONS = [
	"unchanged",
	"always-remove",
	"expired",
	"resolved",
	"over-cap",
	"gone",
] as const;
export const KEPT_REASONS = [
	"changed",
	"unpushed",
	"ignored-files",
	"unreadable",
	"in-use",
	"not-ours",
	"keep-days",
	"keep-until-resolved",
	"live",
	"locked-by-other",
	"symlinked",
	"shared",
	"nested-checkout",
	"remove-failed",
	"superseded",
] as const;
export type RemovalReason =
	(typeof REMOVED_REASONS)[number] | (typeof KEPT_REASONS)[number];

/** One decision on one workspace, for each product's history list. */
export interface RemovalRecord {
	id: string;
	dir: string;
	project?: string;
	removed: boolean;
	reason: RemovalReason;
	/** What keeps it, when the reason alone does not say: "2 uncommitted files". */
	detail?: string;
	at: string;
	/** The first command that did not end well, or the last one. */
	teardown?: HookResult;
	/** Every command that ran before the removal, in order. */
	ran?: HookResult[];
	/** The branch a removed folder was on; null is none, absent when it was not read. */
	branch?: string | null;
	/** The commit a removed folder was at; absent when it was not read. */
	head?: string;
}

export function workspaceDir(owner: WorkspaceOwner, id: string): string {
	return join(resolve(owner.parentDir), `${owner.prefix}${id}`);
}

function lockOf(dir: string, side: Sidecar | null): string | null {
	const admin = linkedGitDir(dir);
	const lockFile = admin ? join(admin, "locked") : null;
	if (lockFile && existsSync(lockFile))
		return readFileSync(lockFile, "utf8").trim();
	return side?.lock ?? null;
}

/** `git worktree` calls still running, by repository admin dir; each waits for the one before. */
const adminCalls = new Map<string, Promise<unknown>>();

// Add, lock, remove and prune all rewrite .git/worktrees; one reading another's half-written
// entry fails ("failed to read .git/worktrees/<name>/commondir"), so they run one at a time.
async function oneAdminCallAtATime<T>(
	repo: string,
	work: () => Promise<T>,
): Promise<T> {
	const key = adminKey(repo);
	const before = adminCalls.get(key) ?? Promise.resolve();
	const run = before.catch(() => {}).then(work);
	const settled = run.catch(() => {});
	adminCalls.set(key, settled);
	try {
		return await run;
	} finally {
		if (adminCalls.get(key) === settled) adminCalls.delete(key);
	}
}

function isInside(child: string, parent: string): boolean {
	const rel = normalize(child) + sep;
	return rel.startsWith(normalize(parent) + sep);
}

/** A `.git` below the top that is not one of this workspace's own submodules. */
function hasNestedCheckout(dir: string): boolean {
	const own = [join(dir, ".git")];
	const admin = linkedGitDir(dir);
	if (admin) {
		own.push(admin);
		const common = commonDirOf(admin);
		if (common) own.push(join(common, "modules"));
	}
	const walk = (at: string): boolean => {
		let entries: import("node:fs").Dirent[];
		try {
			entries = readdirSync(at, { withFileTypes: true });
		} catch {
			return false;
		}
		for (const entry of entries) {
			const path = join(at, entry.name);
			if (entry.name === ".git") {
				if (at === dir) continue;
				if (entry.isDirectory()) return true;
				const target = linkedGitDir(at);
				if (!target || !own.some((o) => isInside(target, o))) return true;
				continue;
			}
			if (entry.isDirectory() && !entry.isSymbolicLink() && walk(path))
				return true;
		}
		return false;
	};
	return walk(dir);
}

/** A clone other worktrees hang off, so removing it would break them. */
function isShared(dir: string): boolean {
	const worktrees = join(dir, ".git", "worktrees");
	try {
		return readdirSync(worktrees).length > 0;
	} catch {
		return false;
	}
}

interface Judge {
	owner: WorkspaceOwner;
	env: Record<string, string>;
	isLive?: (id: string) => boolean;
	/** Another thread or a terminal works in it. */
	inUse?: (dir: string) => boolean | Promise<boolean>;
	/** The folder is this product's by its place and name, so no facts beside it are asked for. */
	named?: boolean;
	/** The person asked for this removal, so the work in it goes too. */
	asked?: boolean;
	/** A file this product wrote in the checkout. */
	isOurs?: (path: string) => boolean;
}

interface Kept {
	reason: RemovalReason;
	detail?: string;
}

/** The guard that keeps `dir`, or null when nothing does. */
function guard(
	dir: string,
	id: string,
	side: Sidecar | null,
	judge: Judge,
): RemovalReason | null {
	if (lstatSync(dir).isSymbolicLink()) return "symlinked";
	if (judge.isLive?.(id)) return "live";
	const lock = lockOf(dir, side);
	if (lock !== null && !lock.startsWith(judge.owner.lockPrefix))
		return "locked-by-other";
	if (isShared(dir)) return "shared";
	if (hasNestedCheckout(dir)) return "nested-checkout";
	return null;
}

/** Why `dir` may not be deleted now, or null: the one decision every removal takes, again right before it deletes. */
async function keeps(
	dir: string,
	id: string,
	side: Sidecar | null,
	judge: Judge,
): Promise<Kept | null> {
	const blocked = guard(dir, id, side, judge);
	if (blocked) return { reason: blocked };
	if (!judge.named && !madeHere(dir, judge.owner.lockPrefix))
		return { reason: "not-ours" };
	if (await judge.inUse?.(dir)) return { reason: "in-use" };
	if (judge.asked) return null;
	return workIn(dir, judge.env, judge.isOurs).catch(() => ({
		reason: "unreadable",
	}));
}

// A git killed mid-checkout can hold the directory for a moment on Windows (#937).
const REMOVE_RETRIES = { maxRetries: 10, retryDelay: 200 } as const;

/**
 * Deletes the branch made for a worktree that is gone, while it is still at the commit it was made at.
 * Git itself refuses one that is checked out somewhere else. Runs in the repository's admin queue.
 */
async function dropUnusedBranch(
	repo: string,
	side: Pick<Sidecar, "branch" | "start"> | null,
	env: Record<string, string>,
): Promise<string | null> {
	if (!side?.branch || !side.start) return null;
	const opts = { cwd: repo, env };
	if ((await tipOf(side.branch, opts)) !== side.start) return null;
	return (await gitOk(["branch", "-D", "--quiet", "--", side.branch], opts))
		? side.branch
		: null;
}

const tipOf = (branch: string, opts: Parameters<typeof git>[1]) =>
	git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], opts).then(
		(out) => out.trim(),
		() => null,
	);

/** `name`, or the first `name-2`, `name-3` no worktree is on, and whether the branch is there already. */
async function freeBranch(
	name: string,
	opts: Parameters<typeof git>[1],
): Promise<{ name: string; there: boolean }> {
	const used = new Set(
		(await git(["worktree", "list", "--porcelain"], opts)).split(/\r?\n/),
	);
	for (let n = 1; ; n++) {
		const next = n === 1 ? name : `${name}-${n}`;
		if (!used.has(`branch refs/heads/${next}`))
			return { name: next, there: (await tipOf(next, opts)) !== null };
	}
}

/**
 * Where `dir` is deleted from, or null when a process holds it open. Windows deletes what it can of
 * such a folder, so there it is renamed first: that works for the whole of it or not at all.
 */
function putAside(dir: string): string | null {
	if (process.platform !== "win32" || !existsSync(dir)) return dir;
	const aside = `${dir}.${randomUUID().slice(0, 8)}`;
	try {
		renameSync(dir, aside);
		return aside;
	} catch {
		return null;
	}
}

/** Folders under their other name that this process is deleting now. */
const beingDeleted = new Set<string>();

/**
 * Gives a folder its own name back when a stop or a failed delete left it under the other one,
 * so it is listed and judged again. Its facts file goes last, so one that is there names it.
 */
function nameBack(root: string): void {
	if (!existsSync(root)) return;
	for (const name of readdirSync(root)) {
		const aside = join(root, name);
		const dir = aside.replace(/\.[0-9a-f]{8}$/, "");
		if (
			dir === aside ||
			beingDeleted.has(aside) ||
			existsSync(dir) ||
			!existsSync(sidecarPath(dir))
		)
			continue;
		try {
			renameSync(aside, dir);
		} catch {
			// Still held open: the next sweep tries again.
		}
	}
}

/**
 * Deletes the folder, git's entry for it and a branch nothing was committed to, which it answers.
 * Null when a process holds the folder open, and then nothing is deleted.
 */
async function removeDir(
	dir: string,
	env: Record<string, string>,
): Promise<{ dropped: string | null } | null> {
	// Read before the folder goes: its `.git` file is what names them.
	const side = readSidecar(dir);
	const admin = linkedGitDir(dir);
	const common = admin ? commonDirOf(admin) : null;
	const at = putAside(dir);
	if (!at) return null;
	beingDeleted.add(at);
	try {
		await rm(at, { recursive: true, force: true, ...REMOVE_RETRIES });
	} catch (error) {
		// Under the other name nothing would find what is left of it.
		if (at !== dir) renameSync(at, dir);
		throw error;
	} finally {
		beingDeleted.delete(at);
	}
	let dropped: string | null = null;
	if (admin && common && existsSync(common))
		await oneAdminCallAtATime(common, async () => {
			// Prune leaves a locked entry.
			rmSync(join(admin, "locked"), { force: true });
			// Run from the common dir: Windows refuses to delete a directory that is git's cwd.
			await gitOk(["worktree", "prune"], { cwd: common, env });
			dropped = await dropUnusedBranch(common, side, env);
		});
	rmSync(sidecarPath(dir), { force: true });
	return { dropped };
}

function record(
	dir: string,
	id: string,
	side: Sidecar | null,
	removed: boolean,
	reason: RemovalReason,
	ran: readonly HookResult[] = [],
	detail?: string,
): RemovalRecord {
	const teardown = ran.find((r) => r.status !== "ok") ?? ran.at(-1);
	return {
		id,
		dir,
		...(side?.project ? { project: side.project } : {}),
		removed,
		reason,
		...(detail ? { detail } : {}),
		at: new Date().toISOString(),
		...(teardown ? { teardown, ran: [...ran] } : {}),
	};
}

const commitAt = (dir: string, env: Record<string, string>) =>
	git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
		cwd: dir,
		env,
	}).then(
		(out) => out.trim(),
		() => null,
	);

/** Removes `dir` for `reason` unless something {@link keeps} it: asked before teardown, and again after it. */
async function removeGuarded(
	dir: string,
	id: string,
	reason: RemovalReason,
	policy: WorkspacePolicy,
	judge: Judge,
	teardownCapMs: number,
): Promise<RemovalRecord> {
	const side = readSidecar(dir);
	if (!existsSync(dir)) {
		rmSync(sidecarPath(dir), { force: true });
		return record(dir, id, side, true, "gone");
	}
	const stays = (kept: Kept, ran?: HookResult[]) =>
		record(dir, id, side, false, kept.reason, ran, kept.detail);
	const steps = [policy.teardown ?? {}, ...(policy.scripts?.removed ?? [])];
	// Before teardown, so a sweep never runs it again in a folder that stays.
	const before = steps.some((step) => commandFor(step))
		? await keeps(dir, id, side, judge)
		: null;
	if (before) return stays(before);
	const teardown = await runHooks(steps, {
		cwd: dir,
		env: judge.env,
		capMs: teardownCapMs,
	});
	const branch = await branchAt(dir);
	const head = await commitAt(dir, judge.env);
	const after = await keeps(dir, id, side, judge);
	if (after) return stays(after, teardown);
	// The awaits above leave a window for a follow-up to resume it; look once more right before removing.
	const last = guard(dir, id, side, judge);
	if (last) return stays({ reason: last }, teardown);
	const gone = await removeDir(dir, judge.env);
	if (!gone) return stays({ reason: "remove-failed" }, teardown);
	return {
		...record(dir, id, side, true, reason, teardown),
		...(branch !== undefined
			? { branch: branch === gone.dropped ? null : branch }
			: {}),
		...(head ? { head } : {}),
	};
}

function unsafeCopy(rel: string): AgentHostError {
	return new AgentHostError(
		"unsafe-copy-path",
		`copy-in path must stay inside the repo: ${rel}`,
	);
}

function assertSafeRel(rel: string): void {
	const norm = normalize(rel);
	const first = norm.split(sep)[0];
	if (isAbsolute(rel) || first === "." || first === ".." || first === ".git")
		throw unsafeCopy(rel);
}

/** The text check cannot see symlinks: resolve the deepest existing parent and keep it under `root`. */
function assertRealInside(root: string, rel: string): void {
	let parent = dirname(join(root, rel));
	while (!existsSync(parent)) parent = dirname(parent);
	if (!isInside(realpathSync(parent), realpathSync(root)))
		throw unsafeCopy(rel);
}

async function pointHead(
	dir: string,
	commit: string,
	branch: WorkspacePolicy["branch"],
	env: Record<string, string>,
	signal?: AbortSignal,
): Promise<void> {
	const opts = { cwd: dir, env, ...(signal ? { signal } : {}) };
	if (branch) {
		const name = await unblockedBranch(branch.name, (ref) =>
			gitOk(["show-ref", "--verify", "--quiet", ref], opts),
		);
		await git(["branch", "-f", name, commit], opts);
		await git(["symbolic-ref", "HEAD", `refs/heads/${name}`], opts);
	} else {
		await git(["update-ref", "--no-deref", "HEAD", commit], opts);
	}
	// core.longpaths: Git for Windows refuses paths past MAX_PATH without it.
	await git(
		["-c", "core.longpaths=true", "reset", "--hard", "--quiet", commit],
		opts,
	);
}

/** Checks the source out at `<parentDir>/<prefix><id>`, locked until `releaseWorkspace`. */
export async function createWorkspace(
	input: CreateWorkspaceInput,
): Promise<Workspace> {
	const dir = workspaceDir(input, input.id);
	const taken = () =>
		new AgentHostError(
			"workspace-exists",
			`${dir} already exists; sweep it first`,
		);
	if (existsSync(sidecarPath(dir))) throw taken();
	mkdirSync(dirname(dir), { recursive: true });
	// Made here or refused, so a failure below only ever removes this attempt's own folder.
	try {
		mkdirSync(dir);
	} catch (e) {
		throw (e as NodeJS.ErrnoException).code === "EEXIST" ? taken() : e;
	}
	const env = gitEnv(input.env ?? personEnv());
	const signal = input.signal;
	const sig = signal ? { signal } : {};
	const { policy, source } = input;
	// Names the attempt, so a late release never removes a later re-add at `dir` (#918).
	const lock = `${input.lockPrefix}${input.lockLabel ?? input.id} ${randomUUID().slice(0, 8)}`;
	const method = source.kind === "remote" ? "clone" : policy.method;
	let head = source.kind === "local" ? source.commit : source.head;
	const side: Sidecar = {
		id: input.id,
		...(input.project ? { project: input.project } : {}),
		method,
		createdAt: new Date().toISOString(),
		ready: false,
	};
	let fetchEnv = env;
	try {
		if (
			source.kind === "local" &&
			!(await hasCommit(source.repo, source.commit, { env, ...sig }))
		)
			throw new AgentHostError(
				"commit-missing",
				`Commit ${source.commit} could not be checked out from this source`,
			);
		if (source.kind === "local" && method === "worktree") {
			const at = { cwd: source.repo, env, ...sig };
			const asked =
				policy.branch &&
				(await unblockedBranch(policy.branch.name, (ref) =>
					gitOk(["show-ref", "--verify", "--quiet", ref], at),
				));
			const again = policy.branch?.again === true;
			let existing: string | undefined;
			// Clear a stale registration at our own path without forcing an existing branch
			// out of another checkout. A concurrent branch creation makes -b fail safely.
			if (asked && (await tipOf(asked, at)))
				await dropRegistration(source.repo, dir, env, input.lockPrefix);
			await oneAdminCallAtATime(source.repo, async () => {
				// Named inside the queue: two worktrees of one repository may ask for the same name.
				const on = asked
					? again && (await tipOf(asked, at))
						? { name: asked, there: true }
						: await freeBranch(asked, at)
					: null;
				if (on?.there) existing = on.name;
				else if (on) {
					side.branch = on.name;
					side.start = source.commit;
				}
				const branchArgs = existing ? [] : on ? ["-b", on.name] : ["--detach"];
				await git(
					[
						// The log tells what a worktree left behind; a bare repository keeps none unasked.
						"-c",
						"core.logAllRefUpdates=true",
						"worktree",
						"add",
						...branchArgs,
						"--no-checkout",
						...(existing ? [] : ["-f", "-f"]),
						dir,
						existing ?? source.commit,
					],
					at,
				);
			});
			// Populate the index and files without running post-checkout or moving the branch.
			const opts = { cwd: dir, env, ...sig };
			await git(
				["-c", "core.longpaths=true", "read-tree", "--reset", "-u", "HEAD"],
				opts,
			);
			if (existing) head = (await git(["rev-parse", "HEAD"], opts)).trim();
			side.start = head;
			await oneAdminCallAtATime(source.repo, () =>
				git(["worktree", "lock", "--reason", lock, dir], {
					cwd: source.repo,
					env,
					...sig,
				}),
			);
		} else if (source.kind === "local") {
			await git(["clone", "--no-checkout", "--quiet", source.repo, dir], {
				cwd: dirname(dir),
				env,
				...sig,
			});
			const opts = { cwd: dir, env, ...sig };
			if (!(await gitOk(["cat-file", "-e", `${source.commit}^{commit}`], opts)))
				await git(["fetch", "--quiet", "origin", source.commit], opts);
			await pointHead(dir, source.commit, policy.branch, env, signal);
			side.lock = lock;
			side.start = source.commit;
		} else {
			await git(["init", "--quiet"], { cwd: dir, env, ...sig });
			await git(["remote", "add", "origin", source.url], {
				cwd: dir,
				env,
				...sig,
			});
			fetchEnv = gitEnv(input.env ?? personEnv(), source.credential);
			const shas = [source.head, ...(source.base ? [source.base] : [])];
			await git(
				["fetch", "--depth", "1", "--no-tags", "--quiet", "origin", ...shas],
				{
					cwd: dir,
					env: fetchEnv,
					...sig,
				},
			);
			for (const sha of shas)
				await git(["cat-file", "-e", `${sha}^{commit}`], {
					cwd: dir,
					env,
					...sig,
				});
			await pointHead(dir, source.head, policy.branch, env, signal);
			side.lock = lock;
			side.start = source.head;
		}
		writeSidecar(dir, side);

		const submodules = policy.submodules ?? "skip";
		if (submodules !== "skip")
			await git(
				[
					"submodule",
					"update",
					"--init",
					...(submodules === "recursive" ? ["--recursive"] : []),
				],
				{ cwd: dir, env: fetchEnv, ...sig },
			);

		const copied: string[] = [];
		if (source.kind === "local")
			for (const rel of policy.copyIn ?? []) {
				assertSafeRel(rel);
				const from = join(source.repo, rel);
				if (!existsSync(from)) continue;
				assertRealInside(source.repo, rel);
				assertRealInside(dir, rel);
				const to = join(dir, rel);
				if (existsSync(to) && lstatSync(to).isSymbolicLink())
					throw unsafeCopy(rel);
				cpSync(from, to, {
					recursive: true,
					force: true,
					verbatimSymlinks: true,
				});
				copied.push(rel);
			}

		const workspace: Workspace = {
			id: input.id,
			dir,
			method,
			head,
			...(source.kind === "remote" && source.base ? { base: source.base } : {}),
			copied,
			lock,
		};
		const results = await runHooks(
			[policy.setup ?? {}, ...(policy.scripts?.made ?? [])],
			{
				cwd: dir,
				env,
				silenceMs: input.setupSilenceMs ?? SETUP_SILENCE_MS,
				...(input.onOutput ? { onOutput: input.onOutput } : {}),
				...sig,
			},
		);
		signal?.throwIfAborted();
		const setup = results.length ? { id: randomUUID(), results } : undefined;
		if (setup) workspace.setup = setup;
		writeSidecar(dir, {
			...side,
			ready: true,
			...(setup
				? {
						setup: {
							...setup,
							results: results.map((r) => ({
								...r,
								output: r.output.slice(-KEPT_OUTPUT),
							})),
						},
					}
				: {}),
		});
		return workspace;
	} catch (err) {
		// A git killed mid-checkout may hold it longer than the rename waits; nobody works in it yet.
		try {
			if (!(await removeDir(dir, env)))
				await rm(dir, { recursive: true, force: true, ...REMOVE_RETRIES });
		} catch {}
		if (source.kind === "local" && method === "worktree")
			await dropRegistration(source.repo, dir, env, input.lockPrefix)
				.then(() =>
					oneAdminCallAtATime(source.repo, () =>
						dropUnusedBranch(source.repo, side, env),
					),
				)
				.catch(() => {});
		throw err;
	}
}

const samePath = (a: string, b: string) =>
	process.platform === "win32"
		? resolve(a).toLowerCase() === resolve(b).toLowerCase()
		: resolve(a) === resolve(b);

/**
 * A `worktree add` killed mid-way leaves its admin entry locked "initializing", which prune
 * never clears: drop the entry for `dir` unless someone else's lock holds it (#918).
 */
async function dropRegistration(
	repo: string,
	dir: string,
	env: Record<string, string>,
	lockPrefix: string,
): Promise<void> {
	// Scans and deletes admin entries, so it runs in the same queue as add, lock, remove and prune.
	await oneAdminCallAtATime(repo, async () => {
		const common = resolve(
			repo,
			(await git(["rev-parse", "--git-common-dir"], { cwd: repo, env })).trim(),
		);
		const admins = join(common, "worktrees");
		if (!existsSync(admins)) return;
		// Git stores the real path, so a symlinked parent (macOS /var) or a Windows 8.3 alias (RUNNER~1) must be resolved to match it.
		let parent = dirname(dir);
		try {
			parent = realpathSync.native(parent);
		} catch {}
		const target = join(parent, basename(dir));
		for (const name of readdirSync(admins)) {
			const entry = join(admins, name);
			let gitdir: string;
			try {
				gitdir = readFileSync(join(entry, "gitdir"), "utf8").trim();
			} catch {
				continue;
			}
			if (!samePath(dirname(gitdir), target)) continue;
			const lockFile = join(entry, "locked");
			const lock = existsSync(lockFile)
				? readFileSync(lockFile, "utf8").trim()
				: null;
			if (
				lock !== null &&
				lock !== "initializing" &&
				!lock.startsWith(lockPrefix)
			)
				continue;
			rmSync(entry, { recursive: true, force: true });
		}
		await gitOk(["worktree", "prune"], { cwd: repo, env });
	});
}

/**
 * Where a deleted worktree of `repo` at `dir` stood: its branch or commit, from the entry git
 * keeps until a prune, else the tip of `branch` if it is still there. Null once both are gone;
 * a repository git cannot read throws.
 */
export async function lostWorktree(
	repo: string,
	dir: string,
	branch?: string | null,
): Promise<{ branch: string | null; head: string } | null> {
	const opts = { cwd: repo, env: gitEnv(personEnv()) };
	const out = await git(["worktree", "list", "--porcelain", "-z"], opts);
	let parent = dirname(dir);
	// The whole thread folder may be gone: resolve the nearest part that is still there.
	const tail = [basename(dir)];
	while (!existsSync(parent) && dirname(parent) !== parent) {
		tail.unshift(basename(parent));
		parent = dirname(parent);
	}
	try {
		parent = realpathSync.native(parent);
	} catch {}
	const real = join(parent, ...tail);
	for (const block of out.split("\0\0")) {
		const fields = block.split("\0").filter(Boolean);
		const at = fields.find((f) => f.startsWith("worktree "))?.slice(9);
		const head = fields.find((f) => f.startsWith("HEAD "))?.slice(5);
		if (!at || !head || /^0+$/.test(head)) continue;
		if (!samePath(at, dir) && !samePath(at, real)) continue;
		const ref = fields.find((f) => f.startsWith("branch "))?.slice(7);
		return { branch: ref?.replace(/^refs\/heads\//, "") ?? null, head };
	}
	if (!branch) return null;
	const ref = `refs/heads/${branch}`;
	const tips = await git(
		["for-each-ref", "--format=%(objectname) %(refname)", ref],
		opts,
	);
	// The pattern also matches every branch under `branch/`.
	const tip = tips.split("\n").find((l) => l.endsWith(` ${ref}`));
	return tip ? { branch, head: tip.slice(0, tip.indexOf(" ")) } : null;
}

export interface ReleaseInput extends WorkspaceOwner {
	id: string;
	policy: WorkspacePolicy;
	env?: Readonly<Record<string, string | undefined>>;
	teardownCapMs?: number;
	/** See {@link Judge}. */
	inUse?: Judge["inUse"];
	named?: boolean;
	asked?: boolean;
	isOurs?: Judge["isOurs"];
	isLive?: () => boolean;
	/** A late release: act only while the lock is still this attempt's `Workspace.lock` (#918). */
	onlyLock?: string;
}

function unlock(
	dir: string,
	side: Sidecar | null,
	lockPrefix: string,
): boolean {
	const admin = linkedGitDir(dir);
	if (side?.lock?.startsWith(lockPrefix)) {
		const { lock: _drop, ...rest } = side;
		writeSidecar(dir, rest);
	}
	const lockFile = admin ? join(admin, "locked") : null;
	if (!lockFile || !existsSync(lockFile)) return true;
	if (!readFileSync(lockFile, "utf8").trim().startsWith(lockPrefix))
		return false;
	rmSync(lockFile, { force: true });
	return true;
}

async function evictOverCap(
	owner: WorkspaceOwner,
	project: string | undefined,
	policy: WorkspacePolicy,
	judge: Judge,
	teardownCapMs: number,
	policyFor: (id: string) => WorkspacePolicy = () => policy,
): Promise<RemovalRecord[]> {
	if (!project) return [];
	const cap = policy.keptPerProject ?? DEFAULT_KEPT_PER_PROJECT;
	const kept = ownedEntries(owner)
		.map(({ id, dir }) => ({ id, dir, side: readSidecar(dir) }))
		.filter((e) => e.side?.project === project && e.side.keptAt)
		.sort((a, b) => (b.side?.keptAt ?? "").localeCompare(a.side?.keptAt ?? ""));
	const out: RemovalRecord[] = [];
	for (const e of kept.slice(cap))
		out.push(
			await removeGuarded(
				e.dir,
				e.id,
				"over-cap",
				policyFor(e.id),
				judge,
				teardownCapMs,
			),
		);
	return out;
}

/** What a retention rule decides at run end: remove (and why), or keep (and why). */
function atRunEnd(r: Retention): {
	remove: RemovalReason | null;
	kept: RemovalReason;
} {
	switch (r.kind) {
		case "always-remove":
			return { remove: "always-remove", kept: "always-remove" };
		case "remove-unless-changed":
			return { remove: "unchanged", kept: "changed" };
		case "keep-days":
			return { remove: null, kept: "keep-days" };
		case "keep-until-resolved":
			return { remove: null, kept: "keep-until-resolved" };
	}
}

async function keep(
	dir: string,
	id: string,
	reason: RemovalReason,
	detail?: string,
): Promise<RemovalRecord> {
	const side = readSidecar(dir);
	if (side)
		writeSidecar(dir, {
			...side,
			keptAt: side.keptAt ?? new Date().toISOString(),
		});
	return record(dir, id, side, false, reason, [], detail);
}

/** Reasons a folder itself gives: a turn that takes it up again must take it as it is. */
const ITS_OWN: readonly RemovalReason[] = [
	"changed",
	"unpushed",
	"ignored-files",
	"unreadable",
	"remove-failed",
];

/** A run-end removal that the folder's work or a failed delete stopped starts the kept clock, so the cap counts it. */
async function keptIfNotRemoved(r: RemovalRecord): Promise<RemovalRecord> {
	if (r.removed || !ITS_OWN.includes(r.reason)) return r;
	const kept = await keep(r.dir, r.id, r.reason, r.detail);
	return r.teardown ? { ...kept, teardown: r.teardown, ran: r.ran } : kept;
}

/**
 * At run end: unlocks the workspace, applies the retention rule, then the per-project
 * cap. The first record is this workspace's; any after it are cap evictions.
 */
export async function releaseWorkspace(
	input: ReleaseInput,
): Promise<RemovalRecord[]> {
	const dir = workspaceDir(input, input.id);
	const env = gitEnv(input.env ?? personEnv());
	const judge: Judge = {
		owner: input,
		env,
		named: input.named || input.prefix !== "",
		...(input.inUse ? { inUse: input.inUse } : {}),
		...(input.isLive ? { isLive: input.isLive } : {}),
		...(input.asked ? { asked: true } : {}),
		...(input.isOurs ? { isOurs: input.isOurs } : {}),
	};
	const cap = input.teardownCapMs ?? TEARDOWN_CAP_MS;
	const side = readSidecar(dir);
	if (!existsSync(dir)) {
		rmSync(sidecarPath(dir), { force: true });
		return [record(dir, input.id, side, true, "gone")];
	}
	if (
		input.onlyLock !== undefined &&
		(lstatSync(dir).isSymbolicLink() || lockOf(dir, side) !== input.onlyLock)
	)
		return [record(dir, input.id, side, false, "superseded")];
	if (!lstatSync(dir).isSymbolicLink() && !unlock(dir, side, input.lockPrefix))
		return [record(dir, input.id, side, false, "locked-by-other")];
	const rule = atRunEnd(input.policy.retention);
	const first = rule.remove
		? await keptIfNotRemoved(
				await removeGuarded(
					dir,
					input.id,
					rule.remove,
					input.policy,
					judge,
					cap,
				),
			)
		: await keep(dir, input.id, rule.kept);
	return [
		first,
		...(await evictOverCap(input, side?.project, input.policy, judge, cap)),
	];
}

/** Made by this product: it wrote the sidecar, or its lock is on a worktree a crash left before the sidecar. */
export function madeHere(dir: string, lockPrefix: string): boolean {
	if (existsSync(sidecarPath(dir))) return true;
	try {
		return lockOf(dir, null)?.startsWith(lockPrefix) === true;
	} catch {
		return false;
	}
}

export async function removeOrphanWorktree(
	dir: string,
	lockPrefix: string,
	inspectOnly: boolean,
	opts: Pick<Judge, "inUse" | "isOurs"> & { stillOwned?: () => boolean } = {},
): Promise<{ removed: boolean; clearable?: boolean; common: string } | null> {
	const stillOwned = opts.stillOwned ?? (() => true);
	const admin = linkedGitDir(dir);
	const common = admin && commonDirOf(admin);
	if (!common || !madeHere(dir, lockPrefix) || protectedBy(dir, lockPrefix))
		return null;
	const env = { ...gitEnv(personEnv()), GIT_OPTIONAL_LOCKS: "0" };
	const judge: Judge = {
		owner: { parentDir: dirname(dir), prefix: "", lockPrefix },
		env,
		...opts,
	};
	const kept = () => keeps(dir, "", readSidecar(dir), judge);
	if (inspectOnly)
		return { removed: false, clearable: !(await kept()), common };
	if (await kept()) return { removed: false, common };
	return oneAdminCallAtATime(common, async () => {
		if (
			!stillOwned() ||
			protectedBy(dir, lockPrefix) ||
			!madeHere(dir, lockPrefix)
		)
			return null;
		if (await kept()) return { removed: false, common };
		if (!stillOwned()) return null;
		const source = { cwd: common, env };
		if (existsSync(join(admin, "locked")))
			await git(["worktree", "unlock", dir], source);
		if (!stillOwned()) return null;
		const side = readSidecar(dir);
		await git(["worktree", "remove", dir], source);
		rmSync(sidecarPath(dir), { force: true });
		await git(["worktree", "prune"], source);
		await dropUnusedBranch(common, side, env);
		return { removed: true, common };
	});
}

function ownedEntries(owner: WorkspaceOwner): { id: string; dir: string }[] {
	const root = resolve(owner.parentDir);
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true })
		.filter(
			(e) =>
				e.name.startsWith(owner.prefix) &&
				!e.name.endsWith(".workspace.json") &&
				(e.isDirectory() || e.isSymbolicLink()) &&
				// No prefix names ours, so a folder of several repos trusts the marker: a worktree someone else added there stays.
				(owner.prefix !== "" || madeHere(join(root, e.name), owner.lockPrefix)),
		)
		.map((e) => ({
			id: e.name.slice(owner.prefix.length),
			dir: join(root, e.name),
		}));
}

export interface SweepInput extends WorkspaceOwner {
	/** One policy, or the policy for a workspace's project (a per-project override) and its own id. */
	policy:
		| WorkspacePolicy
		| ((project: string | undefined, id?: string) => WorkspacePolicy);
	/** A workspace whose run is still going is never touched. */
	isLive: (id: string) => boolean;
	/** For `keep-until-resolved`. */
	isResolved?: (id: string) => boolean;
	inUse?: Judge["inUse"];
	isOurs?: Judge["isOurs"];
	env?: Readonly<Record<string, string | undefined>>;
	now?: Date;
	teardownCapMs?: number;
}

/**
 * At startup and hourly: every owned entry under `parentDir`, never another
 * product's. A dead run's workspace gets its run-end rule; a kept one its expiry.
 * One that holds work stays under every rule: no one asked for its removal just now.
 */
export async function sweepWorkspaces(
	input: SweepInput,
): Promise<RemovalRecord[]> {
	const env = gitEnv(input.env ?? personEnv());
	const judge: Judge = {
		owner: input,
		env,
		isLive: input.isLive,
		named: input.prefix !== "",
		...(input.inUse ? { inUse: input.inUse } : {}),
		...(input.isOurs ? { isOurs: input.isOurs } : {}),
	};
	const cap = input.teardownCapMs ?? TEARDOWN_CAP_MS;
	const now = (input.now ?? new Date()).getTime();
	const policyOf = (project: string | undefined, id?: string) =>
		typeof input.policy === "function"
			? input.policy(project, id)
			: input.policy;
	const out: RemovalRecord[] = [];
	const projects = new Set<string>();
	nameBack(resolve(input.parentDir));
	for (const { id, dir } of ownedEntries(input)) {
		const side = readSidecar(dir);
		if (side?.project) projects.add(side.project);
		// One entry that throws (EBUSY on Windows) is recorded and the sweep goes on (#918).
		try {
			out.push(await sweepOne(id, dir, side, policyOf(side?.project, id)));
		} catch {
			out.push(record(dir, id, side, false, "remove-failed"));
		}
	}
	for (const project of projects)
		out.push(
			...(await evictOverCap(
				input,
				project,
				policyOf(project),
				judge,
				cap,
				(id) => policyOf(project, id),
			)),
		);
	return out;

	async function sweepOne(
		id: string,
		dir: string,
		side: Sidecar | null,
		policy: WorkspacePolicy,
	): Promise<RemovalRecord> {
		const r = policy.retention;
		if (!side?.keptAt) {
			const rule = atRunEnd(r);
			if (input.isLive(id)) return record(dir, id, side, false, "live");
			if (!rule.remove) {
				// A dead run with a keep rule: unlock our own lock and start its clock now.
				if (!lstatSync(dir).isSymbolicLink())
					unlock(dir, side, input.lockPrefix);
				return keep(dir, id, rule.kept);
			}
			return keptIfNotRemoved(
				await removeGuarded(dir, id, rule.remove, policy, judge, cap),
			);
		}
		const age = now - Date.parse(side.keptAt);
		if (r.kind === "keep-days" && age < r.days * 86_400_000)
			return record(dir, id, side, false, "keep-days");
		if (r.kind === "keep-until-resolved" && !input.isResolved?.(id))
			return record(dir, id, side, false, "keep-until-resolved");
		const reason: RemovalReason =
			r.kind === "keep-days"
				? "expired"
				: r.kind === "keep-until-resolved"
					? "resolved"
					: r.kind === "always-remove"
						? "always-remove"
						: "unchanged";
		return removeGuarded(dir, id, reason, policy, judge, cap);
	}
}

/** Field by field: a project's own value wins, else the global one; `inherited` names the fields that read "From global settings" (#925). */
export function resolveWorkspacePolicy(
	global: WorkspacePolicy,
	project: Partial<WorkspacePolicy> = {},
): { policy: WorkspacePolicy; inherited: (keyof WorkspacePolicy)[] } {
	const keys = new Set([
		...Object.keys(global),
		...Object.keys(project),
	]) as Set<keyof WorkspacePolicy>;
	const inherited = [...keys].filter((k) => project[k] === undefined);
	return {
		policy: {
			...global,
			...Object.fromEntries(
				Object.entries(project).filter(([, v]) => v !== undefined),
			),
		},
		inherited,
	};
}

/** What a workspace's sidecar says about it, or null for an entry with none. */
export interface WorkspaceInfo {
	id: string;
	dir: string;
	project?: string;
	method: "worktree" | "clone";
	createdAt: string;
	keptAt?: string;
}

export function workspaceInfo(dir: string): WorkspaceInfo | null {
	const side = readSidecar(dir);
	if (!side || !existsSync(dir)) return null;
	return {
		id: side.id,
		dir,
		...(side.project ? { project: side.project } : {}),
		method: side.method,
		createdAt: side.createdAt,
		...(side.keptAt ? { keptAt: side.keptAt } : {}),
	};
}

/** A repository that moved still has worktrees linked to its old folder; git rewrites both ends. */
export async function repairWorktrees(
	repo: string,
	dirs: readonly string[],
): Promise<void> {
	await git(["worktree", "repair", ...dirs], {
		cwd: repo,
		env: gitEnv(personEnv()),
	});
}

/**
 * A workspace taken up again as it is by a later attempt of its run: locked again under a new
 * reason, its kept clock cleared. One whose setup never ended is taken up only while it holds work,
 * or git cannot say. `setup` tells of one that was cut off or did not end well. Null when there is
 * nothing to take up.
 */
export async function resumeWorkspace(
	input: WorkspaceOwner & {
		id: string;
		lockLabel?: string;
		env?: Readonly<Record<string, string | undefined>>;
		/** The project whose policy now governs it; null clears an older one. Left as is when absent. */
		project?: string | null;
	},
): Promise<{ lock: string; setup?: SetupRun } | null> {
	const dir = workspaceDir(input, input.id);
	if (!existsSync(join(dir, ".git")) || lstatSync(dir).isSymbolicLink())
		return null;
	const env = gitEnv(input.env ?? personEnv());
	const found = readSidecar(dir);
	if (
		!found?.ready &&
		!found?.keptAt &&
		!(await workIn(dir, env).catch((): Work => ({ reason: "changed" })))
	)
		return null;
	// An earlier version never said whether a setup ended, so only a `false` of ours does.
	const cutOff = found?.ready === false && !found.keptAt;
	const side: Sidecar = found ?? {
		id: input.id,
		method: linkedGitDir(dir) ? "worktree" : "clone",
		createdAt: new Date().toISOString(),
	};
	const current = lockOf(dir, side);
	if (current !== null && !current.startsWith(input.lockPrefix)) return null;
	const lock = `${input.lockPrefix}${input.lockLabel ?? input.id} ${randomUUID().slice(0, 8)}`;
	const { keptAt: _kept, lock: _old, ...was } = side;
	const kept: Sidecar = {
		...was,
		ready: true,
		...(cutOff
			? {
					setup: {
						id: randomUUID(),
						results: [{ status: "aborted", exitCode: null, output: "" }],
					},
				}
			: {}),
	};
	const { project: _project, ...bare } = kept;
	const rest: Sidecar =
		input.project === undefined
			? kept
			: input.project === null
				? bare
				: { ...bare, project: input.project };
	const admin = linkedGitDir(dir);
	const common = admin ? commonDirOf(admin) : null;
	if (admin && common) {
		await oneAdminCallAtATime(common, async () => {
			rmSync(join(admin, "locked"), { force: true });
			await git(["worktree", "lock", "--reason", lock, dir], {
				cwd: common,
				env,
			});
		});
		writeSidecar(dir, rest);
	} else writeSidecar(dir, { ...rest, lock });
	const setup = failedSetup(rest);
	return setup ? { lock, setup } : { lock };
}

function failedSetup(side: Sidecar | null): SetupRun | undefined {
	return side?.setup?.results.some((r) => r.status !== "ok")
		? side.setup
		: undefined;
}

/** What `dir`'s setup did when something in it did not end well, for a run that works there in place. */
export function setupTrouble(dir: string): SetupRun | undefined {
	return failedSetup(readSidecar(dir));
}

/** The guard that would keep `dir` from removal, for a folder this module did not make (a run's own clone); null when none would. */
export function protectedBy(
	dir: string,
	lockPrefix: string,
): RemovalReason | null {
	if (!lstatSync(dir, { throwIfNoEntry: false })) return null;
	return guard(dir, "", readSidecar(dir), {
		owner: { parentDir: dirname(dir), prefix: "", lockPrefix },
		env: {},
	});
}
