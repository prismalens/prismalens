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
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
} from "./hooks.js";
import { leftBehind } from "./left-behind.js";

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
} from "./hooks.js";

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
	branch?: { kind: "detached" } | { kind: "named"; name: string };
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

/** One time a workspace's setup and scripts ran, in order; `id` tells it from the next time. */
export interface SetupRun {
	id: string;
	results: HookResult[];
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

interface Sidecar {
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
	/** What its setup did, outputs shortened. */
	setup?: SetupRun;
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
	at: string;
	/** The first command that did not end well, or the last one. */
	teardown?: HookResult;
	/** Every command that ran before the removal, in order. */
	ran?: HookResult[];
	/** The branch a removed folder was on; null is none, absent when it was not read. */
	branch?: string | null;
}

const sidecarPath = (dir: string) => `${dir}.workspace.json`;

function readSidecar(dir: string): Sidecar | null {
	try {
		return JSON.parse(readFileSync(sidecarPath(dir), "utf8")) as Sidecar;
	} catch {
		return null;
	}
}

function writeSidecar(dir: string, data: Sidecar): void {
	// Renamed into place: a kill part way through never leaves half a file.
	const temp = `${sidecarPath(dir)}.tmp`;
	writeFileSync(temp, JSON.stringify(data, null, 2));
	renameSync(temp, sidecarPath(dir));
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

/** Uncommitted tracked changes or untracked non-ignored files; ignored files never count (#925). */
export async function isChanged(
	dir: string,
	env: Record<string, string>,
): Promise<boolean> {
	// Without its own `.git`, git would answer for a repository around it.
	if (!existsSync(join(dir, ".git"))) return readdirSync(dir).length > 0;
	const admin = linkedGitDir(dir);
	if (!existsSync(join(admin ?? join(dir, ".git"), "index")))
		// Taken up since the kill, a missing or empty file may be the turn's own edit.
		return readSidecar(dir)?.ready || changedBeforeIndex(dir, env);
	const out = await git(["status", "--porcelain", "--untracked-files=all"], {
		cwd: dir,
		env,
	});
	return out.trim().length > 0;
}

/**
 * A checkout killed part way has no index yet, so git would call every file changed. Against the
 * commit's own, a file not yet written or still empty is the checkout's; any other difference counts.
 */
async function changedBeforeIndex(
	dir: string,
	env: Record<string, string>,
): Promise<boolean> {
	if (readdirSync(dir).every((name) => name === ".git")) return false;
	const scratch = mkdtempSync(join(tmpdir(), "prismalens-index-"));
	try {
		const opts = {
			cwd: dir,
			env: { ...env, GIT_INDEX_FILE: join(scratch, "index") },
		};
		await git(["read-tree", "HEAD"], opts);
		const out = await git(
			["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"],
			opts,
		);
		return out
			.split("\0")
			.filter(Boolean)
			.some((line) => {
				const [code, path] = [line.slice(0, 2), line.slice(3)];
				if (code === " D") return false;
				return code !== " M" || statSync(join(dir, path)).size > 0;
			});
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

const lines = async (args: string[], opts: Parameters<typeof git>[1]) =>
	(await git(args, opts)).split(/\r?\n/).filter(Boolean);

/** Changes, or a commit that removing `dir` would lose; throws when git cannot say. */
export async function hasLocalWork(
	dir: string,
	env: Record<string, string>,
	reason: RemovalReason = "unchanged",
): Promise<boolean> {
	if (await isChanged(dir, env)) return true;
	if (!existsSync(join(dir, ".git"))) return false;
	const opts = { cwd: dir, env };
	const admin = linkedGitDir(dir);
	const common = admin && commonDirOf(admin);
	if (admin && !common) return true;
	const lost = async (...revs: string[]) =>
		(await git(["rev-list", "--max-count=1", ...revs], opts)).trim() !== "";
	const side = readSidecar(dir);
	// Nothing worked in a checkout whose setup never ended, so it left nothing behind.
	const left = async (
		saved: (rev: string) => Promise<boolean>,
		start: string | null | undefined = side?.start,
	) => side?.ready !== false && (await leftBehind(opts, start, saved));
	if (!common) {
		if (await gitOk(["rev-parse", "--verify", "--quiet", "refs/stash"], opts))
			return true;
		const source = ["--not", "--remotes", ...(side?.start ? [side.start] : [])];
		return (
			(await lost("HEAD", "--branches", ...source)) ||
			(await left(async (rev) => !(await lost(rev, ...source))))
		);
	}
	// Never the person's own repository, so a branch there saves nothing: the sweep deletes an unused copy whole.
	if (isManagedMirror(common)) {
		const stood = await lines(["reflog", "--format=%H", "HEAD"], opts);
		const tips = await lines(
			["for-each-ref", "--format=%(objectname)", "refs/heads"],
			opts,
		);
		const own = tips.filter((t) => stood.includes(t));
		if (!(await pushed(common, opts, ["HEAD", ...own]))) return true;
		// Git logs no start in a bare repository; an earlier version neither asked it to nor recorded one.
		return left((rev) => pushed(common, opts, [rev]), side?.start ?? null);
	}
	const anywhere = ["--not", "--branches", "--tags", "--remotes"];
	if (await left(async (rev) => !(await lost(rev, ...anywhere)))) return true;
	// At a turn's end the branch it stands on is enough: it stays in the person's repository.
	if (reason === "unchanged") return lost("HEAD", ...anywhere);
	// Run branches aren't independent copies, nor is the branch checked out here, whatever prefix named it.
	const own = (
		await git(["symbolic-ref", "--quiet", "--short", "HEAD"], opts).catch(
			() => "",
		)
	).trim();
	return lost(
		"HEAD",
		"--not",
		...(own ? [`--exclude=${own}`] : []),
		"--exclude=pl/*",
		"--exclude=pl-*",
		"--exclude=prismalens/*",
		"--branches",
		"--remotes",
	);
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

// A git killed mid-checkout can hold the directory for a moment on Windows (#937).
const REMOVE_RETRIES = { maxRetries: 10, retryDelay: 200 } as const;

async function removeDir(
	dir: string,
	env: Record<string, string>,
): Promise<void> {
	const admin = linkedGitDir(dir);
	const common = admin ? commonDirOf(admin) : null;
	if (admin && common && existsSync(common)) {
		// Run from the common dir: Windows refuses to delete a directory that is git's cwd.
		const opts = { cwd: common, env };
		await oneAdminCallAtATime(common, async () => {
			if (existsSync(join(admin, "locked")))
				await gitOk(["worktree", "unlock", dir], opts);
			await gitOk(["worktree", "remove", "--force", "--force", dir], opts);
		});
		await rm(dir, { recursive: true, force: true, ...REMOVE_RETRIES });
		await oneAdminCallAtATime(common, () => gitOk(["worktree", "prune"], opts));
	} else {
		await rm(dir, { recursive: true, force: true, ...REMOVE_RETRIES });
	}
	rmSync(sidecarPath(dir), { force: true });
}

function record(
	dir: string,
	id: string,
	side: Sidecar | null,
	removed: boolean,
	reason: RemovalReason,
	ran: readonly HookResult[] = [],
): RemovalRecord {
	const teardown = ran.find((r) => r.status !== "ok") ?? ran.at(-1);
	return {
		id,
		dir,
		...(side?.project ? { project: side.project } : {}),
		removed,
		reason,
		at: new Date().toISOString(),
		...(teardown ? { teardown, ran: [...ran] } : {}),
	};
}

/** How a removal's teardown is run by a caller that must not wait for it. */
export interface TeardownControl {
	/** Ends the scripts' process trees; the folder then stays for a later sweep. */
	signal?: AbortSignal;
	/** Set, the call answers `superseded` once a teardown script starts, and `done` tells how it ended. */
	onLate?: (dir: string, done: Promise<RemovalRecord>) => void;
}

/** Removals under way in this process, so no folder is torn down twice at once. */
const removals = new Map<
	string,
	{ done: Promise<RemovalRecord>; script: Promise<void> }
>();

async function removeGuarded(
	dir: string,
	id: string,
	reason: RemovalReason,
	keepIfChanged: boolean,
	policy: WorkspacePolicy,
	judge: Judge,
	teardownCapMs: number | undefined,
	{ signal, onLate }: TeardownControl,
): Promise<RemovalRecord> {
	let run = removals.get(dir);
	const own = !run;
	if (!run) {
		let started = () => {};
		const script = new Promise<void>((resolve) => {
			started = resolve;
		});
		const done = remove(
			dir,
			id,
			reason,
			keepIfChanged,
			policy,
			judge,
			teardownCapMs,
			signal,
			() => started(),
		)
			.then(keptIfNotRemoved)
			.finally(() => removals.delete(dir));
		run = { done, script };
		removals.set(dir, run);
	}
	if (!onLate) return run.done;
	const { done, script } = run;
	return Promise.race([
		done,
		script.then(() => {
			if (own) onLate(dir, done);
			return record(dir, id, readSidecar(dir), false, "superseded");
		}),
	]);
}

/**
 * Removes `dir` for `reason` unless a guard keeps it. Teardown runs first,
 * then the guards and, when `keepIfChanged`, the change check are run again.
 */
async function remove(
	dir: string,
	id: string,
	reason: RemovalReason,
	keepIfChanged: boolean,
	policy: WorkspacePolicy,
	judge: Judge,
	teardownCapMs: number | undefined,
	signal: AbortSignal | undefined,
	onScript: () => void,
): Promise<RemovalRecord> {
	const side = readSidecar(dir);
	if (!existsSync(dir)) {
		rmSync(sidecarPath(dir), { force: true });
		return record(dir, id, side, true, "gone");
	}
	const blocked = guard(dir, id, side, judge);
	if (blocked) return record(dir, id, side, false, blocked);
	// A workspace already kept for its changes is re-checked before teardown, so a sweep never re-runs it.
	if (
		keepIfChanged &&
		side?.keptAt &&
		(await hasLocalWork(dir, judge.env, reason).catch(() => true))
	)
		return record(dir, id, side, false, "changed");
	const steps = [policy.teardown ?? {}, ...(policy.scripts?.removed ?? [])];
	const scripted = steps.some((step) => commandFor(step));
	if (scripted) {
		signal?.throwIfAborted();
		onScript();
	}
	const teardown = await runHooks(steps, {
		cwd: dir,
		env: judge.env,
		...(teardownCapMs ? { capMs: teardownCapMs } : {}),
		...(signal ? { signal } : {}),
	});
	// A script cut off by the signal did not finish its work: the folder stays.
	if (scripted) signal?.throwIfAborted();
	const after = guard(dir, id, side, judge);
	if (after) return record(dir, id, side, false, after, teardown);
	if (
		keepIfChanged &&
		(await hasLocalWork(dir, judge.env, reason).catch(() => true))
	)
		return record(dir, id, side, false, "changed", teardown);
	const branch = await branchAt(dir);
	// The awaits above leave a window for a follow-up to resume it; look once more right before removing.
	const last = guard(dir, id, side, judge);
	if (last) return record(dir, id, side, false, last, teardown);
	await removeDir(dir, judge.env);
	return existsSync(dir)
		? record(dir, id, side, false, "remove-failed", teardown)
		: {
				...record(dir, id, side, true, reason, teardown),
				...(branch !== undefined ? { branch } : {}),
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
	if (branch?.kind === "named") {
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
			const branch =
				policy.branch?.kind === "named"
					? await unblockedBranch(policy.branch.name, (ref) =>
							hasCommit(source.repo, ref, { env, ...sig }),
						)
					: undefined;
			const existing =
				branch &&
				(await hasCommit(source.repo, `refs/heads/${branch}`, { env, ...sig }))
					? branch
					: undefined;
			// Clear a stale registration at our own path without forcing an existing branch
			// out of another checkout. A concurrent branch creation makes -b fail safely.
			if (existing)
				await dropRegistration(source.repo, dir, env, input.lockPrefix);
			const branchArgs = existing ? [] : branch ? ["-b", branch] : ["--detach"];
			await oneAdminCallAtATime(source.repo, () =>
				git(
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
					{ cwd: source.repo, env, ...sig },
				),
			);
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
				...(input.setupSilenceMs ? { silenceMs: input.setupSilenceMs } : {}),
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
		await removeDir(dir, env).catch(() => {});
		if (source.kind === "local" && method === "worktree")
			await dropRegistration(source.repo, dir, env, input.lockPrefix).catch(
				() => {},
			);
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

export interface ReleaseInput extends WorkspaceOwner, TeardownControl {
	id: string;
	policy: WorkspacePolicy;
	env?: Readonly<Record<string, string | undefined>>;
	teardownCapMs?: number;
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
	teardownCapMs: number | undefined,
	control: TeardownControl,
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
				true,
				policyFor(e.id),
				judge,
				teardownCapMs,
				control,
			),
		);
	return out;
}

/** What a retention rule decides at run end: remove (and why), or keep (and why). */
function atRunEnd(r: Retention): {
	remove: RemovalReason | null;
	keepIfChanged: boolean;
	kept: RemovalReason;
} {
	switch (r.kind) {
		case "always-remove":
			return {
				remove: "always-remove",
				keepIfChanged: false,
				kept: "always-remove",
			};
		case "remove-unless-changed":
			return { remove: "unchanged", keepIfChanged: true, kept: "changed" };
		case "keep-days":
			return { remove: null, keepIfChanged: false, kept: "keep-days" };
		case "keep-until-resolved":
			return {
				remove: null,
				keepIfChanged: false,
				kept: "keep-until-resolved",
			};
	}
}

async function keep(
	dir: string,
	id: string,
	reason: RemovalReason,
): Promise<RemovalRecord> {
	const side = readSidecar(dir);
	if (side)
		writeSidecar(dir, {
			...side,
			keptAt: side.keptAt ?? new Date().toISOString(),
		});
	return record(dir, id, side, false, reason);
}

/** A run-end removal that a change or a failed delete stopped starts the kept clock, so the cap counts it. */
async function keptIfNotRemoved(r: RemovalRecord): Promise<RemovalRecord> {
	if (r.removed || (r.reason !== "changed" && r.reason !== "remove-failed"))
		return r;
	const kept = await keep(r.dir, r.id, r.reason);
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
	const judge: Judge = { owner: input, env };
	const cap = input.teardownCapMs;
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
		? await removeGuarded(
				dir,
				input.id,
				rule.remove,
				rule.keepIfChanged,
				input.policy,
				judge,
				cap,
				input,
			)
		: await keep(dir, input.id, rule.kept);
	return [
		first,
		...(await evictOverCap(
			input,
			side?.project,
			input.policy,
			judge,
			cap,
			input,
		)),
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

export const MIRROR_TIPS = "prismalens-upstream-tips";

export function isManagedMirror(dir: string): boolean {
	try {
		const config = readFileSync(join(dir, "config"), "utf8");
		return (
			existsSync(join(dir, "HEAD")) &&
			/^\s*mirror\s*=\s*true\s*$/m.test(config) &&
			/never-push(?:-use-pl-pr-create)?:\/\/prismalens/.test(config)
		);
	} catch {
		return false;
	}
}

/** Whether the remote has every commit of `revs`; one git call however many there are. */
async function pushed(
	common: string,
	opts: Parameters<typeof git>[1],
	revs = ["HEAD"],
) {
	const args = ["rev-list", "--max-count=1"];
	if (!isManagedMirror(common))
		return !(await git([...args, ...revs, "--not", "--remotes"], opts)).trim();
	const file = join(common, MIRROR_TIPS);
	if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
	const tips = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
	if (
		!tips.length ||
		tips.some((tip) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip))
	)
		return false;
	const input = [...revs, ...tips.map((tip) => `^${tip}`), ""].join("\n");
	return !(await git([...args, "--stdin"], { ...opts, input })).trim();
}

/** A copy's branches as its clone brought them, one `<sha> <ref>` a line. */
export const MIRROR_CLONED = "prismalens-cloned-heads";

/**
 * A stash, or a branch commit its remote does not have, in a copy about to be deleted. A branch
 * still as the clone brought it is the remote's, even after the remote deleted it. Throws when git cannot say.
 */
export async function mirrorHoldsWork(
	mirror: string,
	signal?: AbortSignal,
): Promise<boolean> {
	const opts = {
		cwd: mirror,
		env: gitEnv(personEnv()),
		...(signal ? { signal } : {}),
	};
	const refs = await lines(
		[
			"for-each-ref",
			"--format=%(objectname) %(refname)",
			"refs/stash",
			"refs/heads",
		],
		opts,
	);
	const file = join(mirror, MIRROR_CLONED);
	const cloned = new Set(
		existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [],
	);
	if (refs.some((ref) => ref.endsWith(" refs/stash"))) return true;
	const own = refs
		.filter((ref) => !cloned.has(ref))
		.map((ref) => ref.slice(0, ref.indexOf(" ")));
	return own.length > 0 && !(await pushed(mirror, opts, own));
}

export async function removeOrphanWorktree(
	dir: string,
	lockPrefix: string,
	inspectOnly: boolean,
	stillOwned: () => boolean = () => true,
) {
	const admin = linkedGitDir(dir);
	const common = admin && commonDirOf(admin);
	if (!common || !madeHere(dir, lockPrefix) || protectedBy(dir, lockPrefix))
		return null;
	const env = { ...gitEnv(personEnv()), GIT_OPTIONAL_LOCKS: "0" };
	const opts = { cwd: dir, env };
	if (await isChanged(dir, env)) return { removed: false, common };
	const clearable = async () =>
		(await pushed(common, opts)) && !(await hasLocalWork(dir, env));
	if (inspectOnly)
		return { removed: false, clearable: await clearable(), common };
	return oneAdminCallAtATime(common, async () => {
		if (
			!stillOwned() ||
			protectedBy(dir, lockPrefix) ||
			!madeHere(dir, lockPrefix)
		)
			return null;
		if (!(await clearable())) return { removed: false, common };
		if (!stillOwned()) return null;
		const source = { cwd: common, env };
		if (existsSync(join(admin, "locked")))
			await git(["worktree", "unlock", dir], source);
		if (!stillOwned()) return null;
		await git(["worktree", "remove", dir], source);
		rmSync(sidecarPath(dir), { force: true });
		await git(["worktree", "prune"], source);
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

export interface SweepInput extends WorkspaceOwner, TeardownControl {
	/** One policy, or the policy for a workspace's project (a per-project override) and its own id. */
	policy:
		| WorkspacePolicy
		| ((project: string | undefined, id?: string) => WorkspacePolicy);
	/** A workspace whose run is still going is never touched. */
	isLive: (id: string) => boolean;
	/** For `keep-until-resolved`. */
	isResolved?: (id: string) => boolean;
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
	const judge: Judge = { owner: input, env, isLive: input.isLive };
	const cap = input.teardownCapMs;
	const now = (input.now ?? new Date()).getTime();
	const policyOf = (project: string | undefined, id?: string) =>
		typeof input.policy === "function"
			? input.policy(project, id)
			: input.policy;
	const out: RemovalRecord[] = [];
	const projects = new Set<string>();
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
				input,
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
			return removeGuarded(
				dir,
				id,
				rule.remove,
				true,
				policy,
				judge,
				cap,
				input,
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
		return removeGuarded(dir, id, reason, true, policy, judge, cap, input);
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
		!(await hasLocalWork(dir, env, "resolved").catch(() => true))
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
