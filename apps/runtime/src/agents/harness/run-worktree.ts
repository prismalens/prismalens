// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A local-folder run works in a `git worktree` (or a clone) of the user's repo under
 * `<location>/pl-<run>`, so the trust the user gave that repo in their agent covers
 * the run (#918). The checkout is agent-host's workspace (#916), made and
 * released under the user's run workspace settings (#925): the app's, overridden per project.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
	createWorkspace,
	gitEnv,
	madeHere,
	personEnv,
	protectedBy,
	type RemovalRecord,
	releaseWorkspace,
	removeOrphanWorktree,
	resumeWorkspace,
	type SetupRun,
	sweepWorkspaces,
	type Work,
	type WorkspaceInfo,
	type WorkspaceOwner,
	type WorkspacePolicy,
	workIn,
	workspaceInfo,
} from "@prismalens/agent-host";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type RunWorkspace,
	type RunWorkspaceOverride,
	type RunWorkspaceSettings,
	resolveRunWorkspaceSettings,
	type WorkspaceRemoval,
} from "@prismalens/wire";
import { agentCommand } from "@prismalens/wire/config/harness";
import * as clock from "../../host/clock.js";
import { rmdirSync, rmSync } from "../../host/config/held-files.js";
import { homeTree } from "../../host/config/index.js";
import { Logger } from "../../host/logger/index.js";
import { folderBytes } from "../../projects/run-workspaces/disk-usage.js";
import { HANDOFF_TRANSCRIPT_PATH } from "../engine/index.js";
import {
	hasOwnShell,
	hasThreadTerminal,
	stopThreadTerminals,
} from "./thread-scripts.js";

const logger = new Logger("RunWorktree");

export const WORKTREE_PREFIX = "pl-";
const LOCK_PREFIX = "prismalens run ";

/** Where the settings come from and where decisions go; RunWorkspacesService sets it at boot. */
export interface RunWorkspaceSource {
	global(): RunWorkspaceSettings;
	/** A project's own values, by its id. */
	override(ownerId: string): RunWorkspaceOverride | undefined;
	/** Every location a project names or any setting ever named, so a sweep still finds their workspaces. */
	locations(): string[];
	record(removals: RecordedRemoval[]): void;
	/** What each repository of a thread that opened several uses, by its folder in the thread's, as saved at its start. */
	rootSettings?(
		runId: string,
	): Promise<ReadonlyMap<string, RunWorkspaceOverride>>;
	/** Whether a thread other than `runId` works in this folder of it, now or when it is next sent a message. */
	usedByOther?(runId: string, dir: string): Promise<boolean>;
	/** The thread's title, for its branch. */
	titleOf?(runId: string): Promise<string | null>;
	/** Resolves once every removal reported so far is stored. */
	settled?(): Promise<void>;
}

const NO_SOURCE: RunWorkspaceSource = {
	global: () => DEFAULT_RUN_WORKSPACE_SETTINGS,
	override: () => undefined,
	locations: () => [],
	record: () => {},
};
let source: RunWorkspaceSource = NO_SOURCE;

/** The folders in a thread's `keptWorktrees`. */
export function readKept(json: string | null | undefined): string[] {
	const dirs: unknown = JSON.parse(json ?? "[]");
	return Array.isArray(dirs) ? dirs.filter((d) => typeof d === "string") : [];
}

export const removalsStored = (): Promise<void> =>
	source.settled?.() ?? Promise.resolve();

export function setRunWorkspaceSource(next: RunWorkspaceSource | null): void {
	source = next ?? NO_SOURCE;
}

export function settingsFor(
	ownerId?: string | null,
): RunWorkspaceSettings & Pick<RunWorkspaceOverride, "scripts"> {
	return resolveRunWorkspaceSettings(
		source.global(),
		ownerId ? source.override(ownerId) : undefined,
	).effective;
}

export function defaultWorktreeRoot(): string {
	return homeTree.worktrees();
}

export function rootOf(location: string | null): string {
	if (!location) return defaultWorktreeRoot();
	return resolve(location.replace(/^~(?=$|[\\/])/, homedir()));
}

/** Every folder a run's workspace can be under: the default, the global location, each override's. */
export function worktreeRoots(): string[] {
	const roots = [
		defaultWorktreeRoot(),
		rootOf(source.global().location),
		...source.locations().map(rootOf),
	];
	return [...new Set(roots)];
}

interface RunBinding {
	/** The project or service whose settings these are; null is the app's. */
	ownerId: string | null;
	settings: ReturnType<typeof settingsFor>;
	root: string;
	branch: string;
	roots: ReadonlyMap<string, RunWorkspaceOverride>;
}
const NO_ROOTS: ReadonlyMap<string, RunWorkspaceOverride> = new Map();
const rootsOf = async (runId: string) =>
	(await source.rootSettings?.(runId)) ?? NO_ROOTS;
/** A repository's folder in its run's, with `/`, as its saved destination names it. */
const destinationOf = (runDir: string, dir: string) =>
	relative(runDir, dir).split(sep).join("/");
const runs = new Map<string, RunBinding>();

/**
 * Fixes a run's settings before its checkouts: those of its project, or the global ones. A follow-up whose workspace is still on disk keeps that workspace's folder.
 */
export async function bindRun(
	runId: string,
	opts: {
		/** A follow-up's recorded workspace path: its folder stays the run's even after the location changed. */
		recorded?: string;
		/** The project whose settings apply; none takes the global ones. */
		projectId?: string | null;
	},
): Promise<RunBinding> {
	const ownerId = opts.projectId ?? null;
	const settings = settingsFor(ownerId);
	const binding: RunBinding = {
		ownerId,
		settings,
		root:
			existingRootOf(runId) ??
			recordedRootOf(runId, opts.recorded) ??
			rootOf(settings.location),
		branch: threadBranch(
			runId,
			(await source.titleOf?.(runId)) ?? null,
			settings.branchPrefix,
		),
		roots: await rootsOf(runId),
	};
	runs.set(runId, binding);
	return binding;
}

/** Only `[a-z0-9-]` of a title reaches the ref, so no title makes it invalid (#1020). */
function slugOf(title: string): string {
	return title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
}

/** A thread's branch: the prefix, its title as a short slug, and six characters of its id. */
export function threadBranch(
	runId: string,
	title: string | null,
	prefix = "",
): string {
	const id = runId
		.replace(/[^a-z0-9]/gi, "")
		.slice(0, 6)
		.toLowerCase();
	const words = slugOf(title ?? "");
	const slug =
		words.length <= 32
			? words
			: words.slice(0, Math.max(0, words.lastIndexOf("-", 32)));
	return `${prefix || "pl"}/${slug || "thread"}-${id}`;
}

export function unbindRun(runId: string): void {
	runs.delete(runId);
}

/** The known location a recorded path sits in as `<root>/pl-<run>/...`; never one no setting named. */
function recordedRootOf(runId: string, recorded?: string): string | null {
	if (!recorded) return null;
	const roots = worktreeRoots();
	for (let dir = resolve(recorded); dirname(dir) !== dir; dir = dirname(dir))
		if (basename(dir) === `${WORKTREE_PREFIX}${runId}`)
			return roots.find((r) => samePath(r, dirname(dir))) ?? null;
	return null;
}

const samePath = (a: string, b: string) =>
	process.platform === "win32"
		? resolve(a).toLowerCase() === resolve(b).toLowerCase()
		: resolve(a) === resolve(b);

function existingRootOf(runId: string): string | null {
	return (
		worktreeRoots().find((root) =>
			existsSync(join(root, `${WORKTREE_PREFIX}${runId}`)),
		) ?? null
	);
}

/** The run's location: the bound one, the one already holding its workspace, else the global one. */
export function worktreeRoot(runId?: string): string {
	return (
		(runId && (runs.get(runId)?.root ?? existingRootOf(runId))) ||
		rootOf(source.global().location)
	);
}

/** A run's repos: the worktree itself for one local repo, the parent of each repo's folder for several. */
export function runWorktreeDir(runId: string): string {
	return join(worktreeRoot(runId), `${WORKTREE_PREFIX}${runId}`);
}

export function toPolicy(
	s: RunWorkspaceSettings & Pick<RunWorkspaceOverride, "scripts">,
	branch?: string,
): WorkspacePolicy {
	return {
		method: s.method,
		retention: s.retention,
		// No automatic cap (#925): the engine's own would evict kept work by count alone.
		keptPerProject: Number.MAX_SAFE_INTEGER,
		setup: s.setup,
		teardown: s.teardown,
		...(s.scripts
			? {
					scripts: {
						made: s.scripts["worktree-made"],
						removed: s.scripts["worktree-removed"],
					},
				}
			: {}),
		copyIn: s.copyIn,
		submodules: s.submodules,
		...(branch ? { branch: { name: branch } } : {}),
	};
}

/** A path as a workspace: owned by its parent folder with no prefix, so a multi-repo run's folders fit too. */
function asWorkspace(dir: string): WorkspaceOwner & { id: string } {
	return {
		parentDir: dirname(dir),
		prefix: "",
		lockPrefix: LOCK_PREFIX,
		id: basename(dir),
	};
}

function isLinkedWorktree(dir: string): boolean {
	try {
		return /^gitdir:/m.test(readFileSync(join(dir, ".git"), "utf8"));
	} catch {
		return false;
	}
}

/** A worktree, or a clone this product made: either way its sidecar or `.git` file says so. */
function isWorkspace(dir: string): boolean {
	return isLinkedWorktree(dir) || existsSync(`${dir}.workspace.json`);
}

/** A folder in a multi-repo run's folder that deleting the folder must not take: a workspace, a link, or a clone others hang off. */
function mustStay(dir: string): boolean {
	try {
		return isWorkspace(dir) || protectedBy(dir, LOCK_PREFIX) !== null;
	} catch {
		return true;
	}
}

const SCRATCH = "unmapped";

/** The folder a thread with no repository works in, `state/runs/<run>/unmapped`, names its run by its parent. */
function scratchRunOf(dir: string): string | null {
	const run = dirname(resolve(dir));
	return basename(dir) === SCRATCH &&
		dirname(run) === resolve(homeTree.stateRuns())
		? basename(run)
		: null;
}

/** `pl-<run>` directly in a location, else the `pl-<run>` a multi-repo folder sits in: a location or a repo may be named `pl-*` too. */
export function runIdOf(dir: string): string | null {
	const scratch = scratchRunOf(dir);
	if (scratch) return scratch;
	const roots = worktreeRoots();
	if (roots.includes(resolve(dir))) return null;
	// A repository keeps its place in the project, so it may sit several folders down.
	let top = resolve(dir);
	while (!roots.includes(dirname(top)) && dirname(top) !== top)
		top = dirname(top);
	const name = basename(dirname(top) === top ? dirname(dir) : top);
	return name.startsWith(WORKTREE_PREFIX)
		? name.slice(WORKTREE_PREFIX.length)
		: null;
}

/**
 * The rule for `dir`: its project's now, with the commands its thread was started with. Those come
 * from the database, since an agent can write the file beside its worktree and teardown runs here.
 */
async function policyForDir(dir: string): Promise<WorkspacePolicy> {
	const settings = settingsFor(workspaceInfo(dir)?.project);
	const runId = runIdOf(dir);
	const own = runId
		? (await rootsOf(runId)).get(destinationOf(runDirOf(dir), dir))
		: undefined;
	return toPolicy({ ...settings, ...own });
}

const usedByOther = async (run: string, dir: string): Promise<boolean> =>
	(await source.usedByOther?.(run, dir).catch(() => true)) ?? false;

/**
 * What the one removal decision (`keeps` in agent-host) asks of the app. A read that fails keeps the folder.
 */
const FACTS = {
	inUse: async (dir: string): Promise<boolean> => {
		const run = runIdOf(dir);
		if (!run) return false;
		return hasThreadTerminal(run) || usedByOther(run, dir);
	},
	isOurs: (path: string): boolean =>
		basename(path) === dirname(HANDOFF_TRANSCRIPT_PATH) && isOwnHandoff(path),
};

/** What will still use this thread's folder once the thread is settled, in words, or null. */
export async function usedAfterSettle(dir: string): Promise<string | null> {
	const run = runIdOf(dir);
	if (!run) return null;
	if (hasOwnShell(run)) return "A terminal is open in it";
	return (await usedByOther(run, dir)) ? "Another thread is using it" : null;
}

/** What deleting this folder would lose, or null; the settle preview and every removal read the same answer. */
export function workHeldIn(dir: string): Promise<Work | null> {
	return workIn(dir, gitEnv(personEnv()), FACTS.isOurs);
}

/** The `pl-<run>` folder that holds `dir`. */
function runDirOf(dir: string): string {
	const roots = worktreeRoots();
	let top = resolve(dir);
	while (!roots.includes(dirname(top)) && dirname(top) !== top)
		top = dirname(top);
	return top;
}

/** A removal with everything that ran before it, for its thread; the stored history keeps only `teardown`. */
export type RecordedRemoval = WorkspaceRemoval &
	Pick<RemovalRecord, "ran" | "head">;

function toRemoval(r: RemovalRecord, reason?: string): RecordedRemoval {
	return {
		runId: runIdOf(r.dir),
		dir: r.dir,
		removed: r.removed,
		reason: reason ?? r.reason,
		...(r.detail ? { detail: r.detail } : {}),
		at: r.at,
		teardown: r.teardown ?? null,
		...(r.ran ? { ran: r.ran } : {}),
		...(r.branch !== undefined ? { branch: r.branch } : {}),
		...(r.head ? { head: r.head } : {}),
	};
}

function report(records: RemovalRecord[], sweep: boolean): void {
	const kept = records.filter((r) => !r.removed && r.reason !== "superseded");
	for (const r of kept)
		if (
			r.reason !== "live" &&
			r.reason !== "keep-days" &&
			r.reason !== "keep-until-resolved"
		)
			logger.warn(`Kept the run workspace ${r.dir}: ${r.detail ?? r.reason}`);
	// A sweep repeats every kept workspace's standing hourly; only what changed or ran is worth a line.
	const worth = records.filter(
		(r) =>
			r.reason !== "superseded" &&
			(r.removed || !sweep || r.ran || r.reason === "remove-failed") &&
			!(r.removed && r.reason === "gone"),
	);
	if (worth.length) source.record(worth.map((r) => toRemoval(r)));
}

export interface AddedWorktree {
	lock: string;
	setup?: SetupRun;
}

/**
 * Checks `commit` out at `dest` under the run's settings. A workspace already there is taken up
 * again as it is, however its last turn ended; only a cut-off setup that holds no work is made again.
 */
export async function addRunWorktree(
	repo: string,
	dest: string,
	commit: string,
	runId: string,
	signal?: AbortSignal,
	opts: {
		onOutput?: (chunk: string) => void;
		/** The branch a deleted worktree stood on: taken up again instead of the run's own. */
		branch?: string;
	} = {},
): Promise<AddedWorktree> {
	// A Remove or sweep already deciding on this folder finishes first; a follow-up never resumes mid-removal.
	await removing.get(dest);
	await sweeping;
	const binding = runs.get(runId);
	// The run's binding names the policy now; an older sidecar may name a same-named service (#1020).
	const resumed = await resumeWorkspace({
		...asWorkspace(dest),
		lockLabel: runId,
		...(binding ? { project: binding.ownerId } : {}),
	});
	if (resumed) return resumed;
	const left = await whileRemoving(dest, release(dest, undefined, "if-clean"));
	if (left && !left.removed)
		throw new Error(
			`The folder ${dest} can't be used: ${KEPT_WORDS[left.reason] ?? "it holds changes"}.`,
		);
	const settings = {
		...(binding?.settings ?? settingsFor(null)),
		...(binding?.roots.get(destinationOf(runWorktreeDir(runId), dest)) ?? {}),
	};
	const policy = toPolicy(settings, binding?.branch);
	const workspace = await createWorkspace({
		...asWorkspace(dest),
		lockLabel: runId,
		...(binding?.ownerId ? { project: binding.ownerId } : {}),
		source: { kind: "local", repo, commit },
		policy: opts.branch
			? { ...policy, branch: { name: opts.branch, again: true } }
			: policy,
		...(signal ? { signal } : {}),
		...(opts.onOutput ? { onOutput: opts.onOutput } : {}),
	});
	return {
		lock: workspace.lock,
		...(workspace.setup ? { setup: workspace.setup } : {}),
	};
}

/** Why a folder in the way was kept, in the words the app's removal history uses. */
const KEPT_WORDS: Partial<Record<RemovalRecord["reason"], string>> = {
	"locked-by-other": "another program holds it",
	symlinked: "it is a link",
	shared: "other worktrees hang off it",
	"nested-checkout": "a checkout inside it is set up",
	"remove-failed": "it could not be deleted",
	"in-use": "another thread or a terminal is using it",
	unreadable: "git could not read it",
};

/**
 * Applies the workspace's retention rule at `dir`: removed unless the removal decision or the rule keeps it,
 * or, with `onlyLock`, a later attempt re-added it. `"if-clean"` removes an unfinished attempt's
 * leftover whatever the rule; `"settled"` keeps one a turn has started in since. True when it is gone.
 */
export function releaseWorktree(
	dir: string,
	onlyLock?: string,
	unasked?: "if-clean" | "settled",
): Promise<boolean> {
	return whileRemoving(
		dir,
		release(dir, onlyLock, unasked).then((r) => r?.removed === true),
	);
}

async function release(
	dir: string,
	onlyLock?: string,
	unasked?: "if-clean" | "settled",
): Promise<RemovalRecord | undefined> {
	const policy = await policyForDir(dir);
	const run = runIdOf(dir);
	const records = await releaseWorkspace({
		...asWorkspace(dir),
		...FACTS,
		named: runDirOf(dir) === resolve(dir),
		...(unasked === "settled" && run ? { isLive: () => runs.has(run) } : {}),
		policy:
			unasked === "if-clean"
				? { ...policy, retention: { kind: "remove-unless-changed" } }
				: policy,
		...(onlyLock !== undefined ? { onlyLock } : {}),
	});
	report(records, unasked === "if-clean");
	return records[0];
}

/**
 * Releases `dir` if it is a workspace, else every workspace inside it at any depth,
 * then deletes what is left. A kept or someone else's workspace keeps `dir`, and so does any other
 * file in it, whatever the workspaces' own rules say.
 */
export async function releaseWorktreesIn(
	dir: string,
	onlyLock?: string,
	settled = false,
): Promise<void> {
	const how = settled ? "settled" : undefined;
	if (!existsSync(dir)) return;
	let kept = false;
	if (isWorkspace(dir)) kept = !(await releaseWorktree(dir, onlyLock, how));
	// Never followed: deleting through a link would take the target's checkouts.
	else if (lstatSync(dir).isSymbolicLink()) kept = true;
	else if (isPlainClone(dir)) kept = mustStay(dir) || (await keptClone(dir));
	else {
		const all = checkoutsIn(dir);
		const own = all.filter(isWorkspace);
		for (const child of own) {
			// Not ours: it keeps its place and so keeps the run folder.
			if (madeHere(child, LOCK_PREFIX))
				kept = !(await releaseWorktree(child, onlyLock, how)) || kept;
			else logger.warn(`Kept ${child}: a worktree PrismaLens did not create`);
		}
		kept = (await clearClones(all.filter((d) => !own.includes(d)))) || kept;
		kept ||= holdsWork(dir);
	}
	if (!kept) rmSync(dir, { recursive: true, force: true });
}

/** A repository keeps its place in the project, this many folders down at most. */
const NESTED_MAX = 12;

/** Every checkout in a thread's folder, never looking inside one or through a link. */
function checkoutsIn(dir: string, depth = 0): string[] {
	if (depth > NESTED_MAX) return [];
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		if (!entry.isDirectory()) return [];
		const child = join(dir, entry.name);
		return isWorkspace(child) || isPlainClone(child)
			? [child]
			: checkoutsIn(child, depth + 1);
	});
}

/**
 * Something in a thread's folder that deleting the folder must not take: any file but PrismaLens's
 * own. It writes no sidecar in a scratch folder, so none there is its own.
 */
function holdsWork(
	dir: string,
	depth = 0,
	scratch = scratchRunOf(dir) !== null,
): boolean {
	if (depth > NESTED_MAX) return true;
	return readdirSync(dir, { withFileTypes: true }).some((entry) => {
		const child = join(dir, entry.name);
		if (mustStay(child)) return true;
		if (!entry.isDirectory()) return scratch || !isOwnSidecar(child);
		if (depth === 0 && entry.name === dirname(HANDOFF_TRANSCRIPT_PATH))
			return !isOwnHandoff(child);
		return holdsWork(child, depth + 1, scratch);
	});
}

/** `holdsWork`, where a folder that cannot be read may hold some. */
export function mayHoldWork(dir: string): boolean {
	try {
		return holdsWork(dir);
	} catch {
		return true;
	}
}

/** Judged by its content: an agent may name a file of its own `*.workspace.json`. */
export function isOwnSidecar(path: string): boolean {
	if (!/\.workspace\.json(\.tmp)?$/.test(path)) return false;
	try {
		const side = JSON.parse(readFileSync(path, "utf8"));
		return (
			typeof side?.id === "string" &&
			typeof side.createdAt === "string" &&
			["worktree", "clone"].includes(side.method)
		);
	} catch {
		return false;
	}
}

function isOwnHandoff(dir: string): boolean {
	const own = basename(HANDOFF_TRANSCRIPT_PATH);
	return readdirSync(dir).every((name) =>
		[".gitignore", own, `.${own}.new`].includes(name),
	);
}

/** Deletes the clones without a sidecar that hold no work, and answers whether one stayed. */
async function clearClones(
	clones: string[],
	inUse = () => false,
): Promise<boolean> {
	let kept = false;
	for (const dir of clones) {
		if (mustStay(dir) || (await keptClone(dir)) || inUse()) kept = true;
		else rmSync(dir, { recursive: true, force: true });
	}
	return kept;
}

/** A clone an earlier version made without a sidecar (`runs/<id>/repo`). */
function isPlainClone(dir: string): boolean {
	try {
		return lstatSync(join(dir, ".git")).isDirectory();
	} catch {
		return false;
	}
}

/** Such a clone stays for what would keep any other folder; git that cannot say keeps it too. */
async function keptClone(dir: string): Promise<boolean> {
	const work = await workHeldIn(dir).catch(
		(): Work => ({ reason: "changed", detail: "git could not read it" }),
	);
	if (!work && !(await FACTS.inUse(dir))) return false;
	logger.warn(
		`Kept the earlier run's clone ${dir}: ${work?.detail ?? "it is in use"}`,
	);
	return true;
}

export interface SweepOptions {
	hasRun?: (id: string) => Promise<boolean>;
	isLive?: (runId: string) => boolean;
	isResolved?: (runId: string) => boolean;
	/** A restart cut the run off and it has not been resumed: its workspace waits for #981's resume. */
	isInterrupted?: (runId: string) => boolean;
}

export function hasRunReceipt(id: string, home?: string): boolean {
	const dir = homeTree.stateRuns(id, home);
	return (
		existsSync(join(dir, "harness.pid")) ||
		existsSync(join(dir, "harness.left"))
	);
}

const untouchable = (opts: SweepOptions, runId: string) =>
	runs.has(runId) || !!opts.isLive?.(runId) || !!opts.isInterrupted?.(runId);

async function sweepIn(
	parentDir: string,
	prefix: string,
	opts: SweepOptions,
): Promise<RemovalRecord[]> {
	const runOf = (id: string) => (prefix ? id : (runIdOf(parentDir) ?? id));
	const held = prefix ? null : runIdOf(join(parentDir, "any"));
	const own = held ? await rootsOf(held) : NO_ROOTS;
	const at = held ? runDirOf(join(parentDir, "any")) : parentDir;
	const records = await sweepWorkspaces({
		parentDir,
		prefix,
		lockPrefix: LOCK_PREFIX,
		...FACTS,
		policy: (project, id) =>
			toPolicy({
				...settingsFor(project),
				...(id ? own.get(destinationOf(at, join(parentDir, id))) : undefined),
			}),
		// A run bound in this process is live even if it started after the caller looked.
		isLive: (id) => untouchable(opts, runOf(id)),
		isResolved: (id) => opts.isResolved?.(runOf(id)) ?? false,
	});
	return records;
}

/**
 * At boot nothing is running, so a `pl-*` entry is a dead run's, even when its lock
 * outlived the process; hourly, `isLive` names the runs still going. Each workspace gets
 * its own retention rule. Answers the run ids whose workspaces are gone.
 */
export function sweepRunWorktrees(opts: SweepOptions = {}): Promise<string[]> {
	const work = sweepAll(opts);
	sweeping = work.catch(() => {});
	return work;
}

let sweeping: Promise<unknown> = Promise.resolve();

async function sweepAll(opts: SweepOptions): Promise<string[]> {
	const gone: string[] = [];
	for (const root of worktreeRoots()) {
		if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
		const entries = readdirSync(root, { withFileTypes: true });
		const known = new Set<string>();
		if (opts.hasRun) {
			for (const entry of entries) {
				if (!entry.isDirectory() || !entry.name.startsWith(WORKTREE_PREFIX))
					continue;
				const id = entry.name.slice(WORKTREE_PREFIX.length);
				if (
					/^[A-Za-z0-9_-]+$/.test(id) &&
					!hasRunReceipt(id) &&
					(await opts.hasRun(id))
				)
					known.add(id);
			}
		}
		const scoped = opts.hasRun
			? {
					...opts,
					isLive: (id: string) => !known.has(id) || !!opts.isLive?.(id),
				}
			: opts;
		// A multi-repo run's folder holds a workspace per repo; it goes once none is left in it.
		for (const entry of entries) {
			const dir = join(root, entry.name);
			const runId = entry.name.slice(WORKTREE_PREFIX.length);
			if (
				!entry.isDirectory() ||
				!entry.name.startsWith(WORKTREE_PREFIX) ||
				isWorkspace(dir) ||
				untouchable(scoped, runId)
			)
				continue;
			const checkouts = checkoutsIn(dir);
			for (const parent of new Set([dir, ...checkouts.map(dirname)]))
				report(await sweepIn(parent, "", scoped), true);
			try {
				// Asked again before each removal: the run can resume, or PrismaLens stop, meanwhile.
				const inUse = () => untouchable(scoped, runId);
				await clearClones(
					checkouts.filter((c) => existsSync(c)),
					inUse,
				);
				if (inUse() || holdsWork(dir)) continue;
				rmSync(dir, { recursive: true, force: true });
				gone.push(runId);
			} catch (e) {
				logger.warn(`Could not sweep the run folder ${dir}`, e);
			}
		}
		const records = await sweepIn(root, WORKTREE_PREFIX, scoped);
		report(
			records.filter((r) => isWorkspace(r.dir) || r.removed),
			true,
		);
		gone.push(...records.filter((r) => r.removed).map((r) => r.id));
	}
	return gone;
}

/** `loose`: no workspace is left in it, so no retention rule is the reason it stays. */
export type KeptFolder = WorkspaceInfo & { loose?: true };

/** A thread's own folder with no workspace of PrismaLens's left in it, kept for what else it holds. */
function looseFolder(dir: string): KeptFolder[] {
	try {
		const since = lstatSync(dir).mtime.toISOString();
		if (isWorkspace(dir) || !mayHoldWork(dir)) return [];
		return [
			{
				id: basename(dir),
				dir,
				method: "worktree",
				createdAt: since,
				keptAt: since,
				loose: true,
			},
		];
	} catch {
		return [];
	}
}

function stateRunIds(): string[] {
	const state = homeTree.stateRuns();
	try {
		return existsSync(state) ? readdirSync(state) : [];
	} catch (e) {
		logger.warn(`Could not list the threads' scratch folders in ${state}`, e);
		return [];
	}
}

/**
 * Every kept workspace under every location, single or inside a multi-repo run's folder;
 * with `any`, also those a guard kept without starting their kept clock, and loose files' folders.
 */
export function keptWorkspaces(runId?: string, any = false): KeptFolder[] {
	const out: KeptFolder[] = [];
	const take = (dir: string) => {
		const info = workspaceInfo(dir);
		if (info && (any || info.keptAt)) out.push(info);
	};
	for (const root of worktreeRoots()) {
		if (!existsSync(root)) continue;
		for (const entry of readdirSync(root, { withFileTypes: true })) {
			if (
				!(entry.isDirectory() || entry.isSymbolicLink()) ||
				!entry.name.startsWith(WORKTREE_PREFIX)
			)
				continue;
			if (runId && entry.name !== `${WORKTREE_PREFIX}${runId}`) continue;
			const dir = join(root, entry.name);
			if (isWorkspace(dir)) take(dir);
			else if (entry.isSymbolicLink()) {
				for (const inner of readdirSync(dir, { withFileTypes: true }))
					if (inner.isDirectory() || inner.isSymbolicLink())
						take(join(dir, inner.name));
			} else {
				const before = out.length;
				for (const inner of readdirSync(dir, { withFileTypes: true }))
					if (inner.isSymbolicLink()) take(join(dir, inner.name));
				for (const path of checkoutsIn(dir)) take(path);
				if (any && out.length === before) out.push(...looseFolder(dir));
			}
		}
	}
	if (any)
		for (const id of runId ? [runId] : stateRunIds())
			out.push(...looseFolder(join(homeTree.stateRuns(id), SCRATCH)));
	return out;
}

const removing = new Map<string, Promise<unknown>>();

/** Marks `dir` as being removed until `work` settles, so a follow-up waits instead of resuming it. */
function whileRemoving<T>(dir: string, work: Promise<T>): Promise<T> {
	const over = work.then(
		() => {},
		() => {},
	);
	removing.set(dir, over);
	return work.finally(() => {
		if (removing.get(dir) === over) removing.delete(dir);
	});
}

/** Resolves once every removal under way is reported; one thread's release can evict another's folder. */
export async function removalsReported(): Promise<void> {
	await Promise.all([...removing.values(), sweeping]);
}

/** Resolves once no removal of these folders is under way and each one is stored with its thread. */
export async function removalsOf(dirs: readonly string[]): Promise<void> {
	await Promise.all([...dirs.map((dir) => removing.get(dir)), sweeping]);
	await removalsStored();
}

/** A run bound in this process still works in its workspace. */
export function isRunBound(runId: string): boolean {
	return runs.has(runId);
}

export async function cleanOrphanWorktrees(
	roots: string[],
	missing: (id: string) => Promise<boolean>,
	now: number,
	inspectOnly = false,
) {
	const skipped: { path: string; command: string }[] = [];
	let bytes = 0;
	for (const root of new Set(roots)) {
		if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
		for (const entry of readdirSync(root, { withFileTypes: true })) {
			if (!entry.isDirectory() || !entry.name.startsWith(WORKTREE_PREFIX))
				continue;
			const id = entry.name.slice(WORKTREE_PREFIX.length);
			const parent = join(root, entry.name);
			const original = lstatSync(parent, {
				throwIfNoEntry: false,
				bigint: true,
			});
			if (!original?.isDirectory()) continue;
			const stillOwned = () => {
				const current = lstatSync(parent, {
					throwIfNoEntry: false,
					bigint: true,
				});
				return (
					!!current?.isDirectory() &&
					current.dev === original.dev &&
					current.ino === original.ino &&
					!runs.has(id)
				);
			};
			if (!/^[A-Za-z0-9_-]+$/.test(id) || runs.has(id) || !(await missing(id)))
				continue;
			if (!stillOwned()) continue;
			const paths = isWorkspace(parent) ? [parent] : checkoutsIn(parent);
			for (const path of paths) {
				try {
					if (
						now - lstatSync(path).mtimeMs <= 86_400_000 ||
						!isLinkedWorktree(path) ||
						!madeHere(path, LOCK_PREFIX)
					)
						continue;
					const size = inspectOnly ? 0 : await folderBytes(path);
					if (size === null || !stillOwned()) continue;
					const result = await whileRemoving(
						path,
						removeOrphanWorktree(path, LOCK_PREFIX, inspectOnly, {
							...FACTS,
							stillOwned,
						}),
					);
					if (!result) continue;
					if (result.removed) bytes += size;
					else if (result.clearable) bytes += (await folderBytes(path)) ?? 0;
					else {
						const command = agentCommand(
							{ binary: "git" },
							[
								"-C",
								result.common,
								"worktree",
								"remove",
								"--force",
								"--force",
								path,
							],
							{ platform: process.platform },
						);
						if (command) skipped.push({ path, command });
					}
				} catch (error) {
					logger.warn(`Kept orphan worktree ${path}: ${error}`);
				}
			}
		}
	}
	return { bytes, skipped };
}

/**
 * A checkout the person's own Remove must not take along, at any depth. A link goes, never its
 * target; a clone directly in the folder goes too, unless a worktree hangs off it or sits in it.
 */
function holdsCheckout(dir: string, depth = 0): boolean {
	return readdirSync(dir, { withFileTypes: true }).some((entry) => {
		const child = join(dir, entry.name);
		if (entry.isSymbolicLink()) return isWorkspace(child);
		if (!entry.isDirectory()) return false;
		if (isWorkspace(child)) return true;
		if (depth > 0 && existsSync(join(child, ".git"))) return true;
		return isPlainClone(child)
			? mustStay(child)
			: holdsCheckout(child, depth + 1);
	});
}

/** Why the person's own Remove leaves a folder of loose files alone, or null. */
function looseGuard(dir: string): RemovalRecord["reason"] | null {
	const guard = protectedBy(dir, LOCK_PREFIX);
	if (guard && guard !== "nested-checkout") return guard;
	return holdsCheckout(dir) ? "nested-checkout" : null;
}

function removeLooseFolder(
	runId: string,
	dir: string,
): { removed: boolean; reason: string } {
	if (!existsSync(dir)) return { removed: false, reason: "gone" };
	let removed = true;
	try {
		const guard = looseGuard(dir);
		if (guard) return { removed: false, reason: guard };
		rmSync(dir, { recursive: true, force: true });
	} catch (e) {
		removed = false;
		logger.warn(`Could not remove the run folder ${dir}`, e);
	}
	const reason = removed ? "removed-by-user" : "remove-failed";
	const at = clock.date().toISOString();
	source.record([
		toRemoval({ id: runId, dir, removed, reason: "remove-failed", at }, reason),
	]);
	return { removed, reason };
}

/** The user's own Remove on the run page: changes and all; the other guards still hold. */
export async function removeKeptWorkspace(
	dir: string,
): Promise<{ removed: boolean; reason: string; detail?: string }> {
	const run = runIdOf(dir);
	if (run && runs.has(run)) return { removed: false, reason: "live" };
	if (run) stopThreadTerminals(run);
	if (
		run &&
		(scratchRunOf(dir) || (runDirOf(dir) === resolve(dir) && !isWorkspace(dir)))
	)
		return removeLooseFolder(run, dir);
	// Marked before the first await: a turn that starts meanwhile waits for the removal.
	const r = await whileRemoving(
		dir,
		policyForDir(dir).then(async (policy) => {
			const [record] = await releaseWorkspace({
				...asWorkspace(dir),
				...FACTS,
				// Its terminals were told to stop just above; the delete itself waits for them.
				inUse: async (at) => !!run && (await usedByOther(run, at)),
				named: runDirOf(dir) === resolve(dir),
				asked: true,
				policy: { ...policy, retention: { kind: "always-remove" } },
			});
			if (!record) return null;
			const reason = record.removed ? "removed-by-user" : record.reason;
			source.record([toRemoval(record, reason)]);
			return { removed: record.removed, reason };
		}),
	);
	if (!r) return { removed: false, reason: "gone" };
	// The folders that only led to it go too, up to the thread's own.
	for (
		let parent = dirname(dir);
		r.removed && runIdOf(parent) && clearedIfEmpty(parent);
		parent = dirname(parent)
	);
	return r;
}

/** Whether an empty folder is gone; removals that end together may each try to delete it. */
function clearedIfEmpty(dir: string): boolean {
	if (!existsSync(dir)) return true;
	try {
		if (readdirSync(dir).length) return false;
		rmdirSync(dir);
		return true;
	} catch {
		return !existsSync(dir);
	}
}

/** Every checkout the thread borrowed, first one first. */
export function borrowedPaths(ws: RunWorkspace): string[] {
	if (ws.layout !== "in_place") return [];
	const each = ws.repos.flatMap((r) => (r.borrowed ? [r.borrowed.path] : []));
	return each.length ? each : ws.borrowed ? [ws.borrowed.path] : [];
}
