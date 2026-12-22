// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A local-folder run works in a `git worktree` (or a clone) of the user's repo under
 * `<location>/pl-<run>`, so the trust the user gave that repo in their agent covers
 * the run (#918). The checkout is agent-host's workspace (#916), made and
 * released under the user's run workspace settings (#925): the app's, overridden per project or service.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Logger } from "@nestjs/common";
import {
	createWorkspace,
	gitEnv,
	type HookResult,
	isChanged,
	madeHere,
	protectedBy,
	type RemovalRecord,
	releaseWorkspace,
	removeOrphanWorktree,
	resumeWorkspace,
	sweepWorkspaces,
	type WorkspaceInfo,
	type WorkspaceOwner,
	type WorkspacePolicy,
	workspaceInfo,
} from "@prismalens/agent-host";
import { homeTree } from "@prismalens/config";
import { agentCommand } from "@prismalens/config/harness";
import { rmSync } from "@prismalens/config/held-files";
import {
	DEFAULT_RUN_WORKSPACE_SETTINGS,
	type RunWorkspaceOverride,
	type RunWorkspaceSettings,
	resolveRunWorkspaceSettings,
	type WorkspaceRemoval,
} from "@prismalens/contracts";
import { folderBytes } from "../../modules/run-workspaces/disk-usage.js";

const logger = new Logger("RunWorktree");

export const WORKTREE_PREFIX = "pl-";
const LOCK_PREFIX = "prismalens run ";

/** Where the settings come from and where decisions go; the Nest service sets it at boot. */
export interface RunWorkspaceSource {
	global(): RunWorkspaceSettings;
	/** A project's or a service's own values, by its id. */
	override(ownerId: string): RunWorkspaceOverride | undefined;
	/** Every location a project or service names or any setting ever named, so a sweep still finds their workspaces. */
	locations(): string[];
	serviceIdOf(serviceName: string): Promise<string | null>;
	record(removals: WorkspaceRemoval[]): void;
}

const NO_SOURCE: RunWorkspaceSource = {
	global: () => DEFAULT_RUN_WORKSPACE_SETTINGS,
	override: () => undefined,
	locations: () => [],
	serviceIdOf: async () => null,
	record: () => {},
};
let source: RunWorkspaceSource = NO_SOURCE;

export function setRunWorkspaceSource(next: RunWorkspaceSource | null): void {
	source = next ?? NO_SOURCE;
}

export function settingsFor(ownerId?: string | null): RunWorkspaceSettings {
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
	settings: RunWorkspaceSettings;
	root: string;
	branch: string;
}
const runs = new Map<string, RunBinding>();

/** Commands still running in a run's folder after its turn (#1334 C6): the folder stays until they end. */
const holds = new Map<string, Set<string>>();

export function holdWorkspace(runId: string, by: string): void {
	holds.set(runId, (holds.get(runId) ?? new Set()).add(by));
}

export function releaseWorkspaceHold(runId: string, by: string): void {
	const held = holds.get(runId);
	held?.delete(by);
	if (!held?.size) holds.delete(runId);
}

export const workspaceHeld = (runId: string) => holds.has(runId);

/**
 * Fixes a run's settings before its checkouts: those of its project or its incident's
 * service, or the global ones. A follow-up whose workspace is still on disk keeps that workspace's folder.
 */
export async function bindRun(
	runId: string,
	opts: {
		serviceName?: string | null;
		/** The service's stable id when known (a rename breaks the name lookup); null is the global policy. */
		serviceId?: string | null;
		/** Null for a scheduled check with no incident (#979). */
		incidentId: string | null;
		/** A follow-up's recorded workspace path: its folder stays the run's even after the location changed. */
		recorded?: string;
		/** A project thread's project name, for its branch (#1020). */
		project?: string | null;
		/** The project whose settings apply; they win over a service's. */
		projectId?: string | null;
	},
): Promise<RunBinding> {
	const ownerId = opts.projectId
		? opts.projectId
		: opts.serviceId !== undefined
			? opts.serviceId
			: opts.serviceName
				? await source.serviceIdOf(opts.serviceName).catch(() => null)
				: null;
	const settings = settingsFor(ownerId);
	const binding: RunBinding = {
		ownerId,
		settings,
		root:
			existingRootOf(runId) ??
			recordedRootOf(runId, opts.recorded) ??
			rootOf(settings.location),
		branch: runBranch(runId, opts, settings.branchPrefix),
	};
	runs.set(runId, binding);
	return binding;
}

/** Only `[a-z0-9-]` from a project's name reaches the ref, so no name makes it invalid (#1020). */
export function projectSlug(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
}

/** Every branch PrismaLens names is `<prefix>/<rest>`, `pl` unless the person set one. */
export function ownBranch(rest: string, prefix = ""): string {
	return `${prefix || "pl"}/${rest}`;
}

export function runBranch(
	runId: string,
	opts: { incidentId: string | null; project?: string | null },
	prefix = "",
): string {
	if (opts.incidentId) return ownBranch(`${opts.incidentId}-${runId}`, prefix);
	const slug = opts.project ? projectSlug(opts.project) : "";
	return ownBranch(slug ? `${slug}-${runId}` : runId, prefix);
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
	s: RunWorkspaceSettings,
	branch?: string,
): WorkspacePolicy {
	return {
		method: s.method,
		retention: s.retention,
		// No automatic cap (#925): the engine's own would evict kept work by count alone.
		keptPerProject: Number.MAX_SAFE_INTEGER,
		setup: s.setup,
		teardown: s.teardown,
		copyIn: s.copyIn,
		submodules: s.submodules,
		branch:
			s.branch === "named" && branch
				? { kind: "named", name: branch }
				: { kind: "detached" },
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

/** `pl-<run>` directly in a location, else the `pl-<run>` a multi-repo folder sits in: a location or a repo may be named `pl-*` too. */
export function runIdOf(dir: string): string | null {
	const roots = worktreeRoots();
	if (roots.includes(resolve(dir))) return null;
	const name = basename(
		roots.includes(resolve(dirname(dir))) ? dir : dirname(dir),
	);
	return name.startsWith(WORKTREE_PREFIX)
		? name.slice(WORKTREE_PREFIX.length)
		: null;
}

function policyForDir(dir: string): WorkspacePolicy {
	return toPolicy(settingsFor(workspaceInfo(dir)?.project));
}

function toRemoval(r: RemovalRecord, reason?: string): WorkspaceRemoval {
	return {
		runId: runIdOf(r.dir),
		dir: r.dir,
		serviceId: r.project ?? null,
		removed: r.removed,
		reason: reason ?? r.reason,
		at: r.at,
		teardown: r.teardown ?? null,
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
			logger.warn(`Kept the run workspace ${r.dir}: ${r.reason}`);
	// A sweep repeats every kept workspace's standing hourly; only what changed is worth a line.
	const worth = records.filter(
		(r) =>
			r.reason !== "superseded" &&
			(r.removed || !sweep || r.reason === "remove-failed") &&
			!(r.removed && r.reason === "gone"),
	);
	if (worth.length) source.record(worth.map((r) => toRemoval(r)));
}

export interface AddedWorktree {
	lock: string;
	setup?: HookResult;
}

/**
 * Checks `commit` out at `dest` under the run's settings, after releasing whatever an earlier
 * attempt left there; a workspace kept from an earlier turn of the run is taken up again as is.
 */
export async function addRunWorktree(
	repo: string,
	dest: string,
	commit: string,
	runId: string,
	signal?: AbortSignal,
	opts: {
		onOutput?: (chunk: string) => void;
		/** `repo` is a URL's shared mirror: a branch in it would be pruned by its next fetch. */
		mirror?: boolean;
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
	await releaseWorktree(dest, undefined, true);
	const settings = binding?.settings ?? settingsFor(null);
	const workspace = await createWorkspace({
		...asWorkspace(dest),
		lockLabel: runId,
		...(binding?.ownerId ? { project: binding.ownerId } : {}),
		source: { kind: "local", repo, commit },
		policy: toPolicy(
			settings,
			opts.mirror && settings.method === "worktree"
				? undefined
				: binding?.branch,
		),
		...(signal ? { signal } : {}),
		...(opts.onOutput ? { onOutput: opts.onOutput } : {}),
	});
	return {
		lock: workspace.lock,
		...(workspace.setup ? { setup: workspace.setup } : {}),
	};
}

/**
 * Applies the workspace's retention rule at `dir`: removed unless a guard or the rule keeps it,
 * or, with `onlyLock`, a later attempt re-added it. `discard` removes an unfinished attempt's
 * leftover whatever the rule. True when it is gone.
 */
export async function releaseWorktree(
	dir: string,
	onlyLock?: string,
	discard = false,
): Promise<boolean> {
	const policy = policyForDir(dir);
	const records = await releaseWorkspace({
		...asWorkspace(dir),
		policy: discard
			? { ...policy, retention: { kind: "always-remove" } }
			: policy,
		...(onlyLock !== undefined ? { onlyLock } : {}),
	});
	report(records, discard);
	return records[0]?.removed === true;
}

/**
 * Releases `dir` if it is a workspace, else every workspace directly inside it,
 * then deletes what is left. A kept or someone else's workspace keeps `dir`.
 */
export async function releaseWorktreesIn(
	dir: string,
	onlyLock?: string,
): Promise<void> {
	if (!existsSync(dir)) return;
	let kept = false;
	if (isWorkspace(dir)) kept = !(await releaseWorktree(dir, onlyLock));
	// Never followed: deleting through a link would take the target's checkouts.
	else if (lstatSync(dir).isSymbolicLink()) kept = true;
	else if (isPlainClone(dir)) kept = await keptClone(dir);
	else {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const child = join(dir, entry.name);
			if (!entry.isDirectory()) continue;
			if (isWorkspace(child)) {
				// Not ours: it keeps its place and so keeps the run folder.
				if (madeHere(child, LOCK_PREFIX))
					kept = !(await releaseWorktree(child, onlyLock)) || kept;
				else logger.warn(`Kept ${child}: a worktree PrismaLens did not create`);
			} else if (isPlainClone(child)) kept = (await keptClone(child)) || kept;
		}
		kept ||= readdirSync(dir).some((name) => mustStay(join(dir, name)));
	}
	if (!kept) rmSync(dir, { recursive: true, force: true });
}

/** A clone an earlier version made without a sidecar (`runs/<id>/repo`). */
function isPlainClone(dir: string): boolean {
	try {
		return lstatSync(join(dir, ".git")).isDirectory();
	} catch {
		return false;
	}
}

/** Such a clone holding changes stays, as the default rule would keep it; a clean one goes. */
async function keptClone(dir: string): Promise<boolean> {
	if (!(await isChanged(dir, gitEnv(process.env)).catch(() => true)))
		return false;
	logger.warn(`Kept the earlier run's clone ${dir}: it holds changes`);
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
	runs.has(runId) ||
	workspaceHeld(runId) ||
	!!opts.isLive?.(runId) ||
	!!opts.isInterrupted?.(runId);

async function sweepIn(
	parentDir: string,
	prefix: string,
	opts: SweepOptions,
): Promise<RemovalRecord[]> {
	const runOf = (id: string) => (prefix ? id : (runIdOf(parentDir) ?? id));
	const records = await sweepWorkspaces({
		parentDir,
		prefix,
		lockPrefix: LOCK_PREFIX,
		policy: (project) => toPolicy(settingsFor(project)),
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
			report(await sweepIn(dir, "", scoped), true);
			if (readdirSync(dir).some((name) => mustStay(join(dir, name)))) continue;
			try {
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

/**
 * Every kept workspace under every location, single or inside a multi-repo run's folder;
 * with `any`, also those a guard kept without starting their kept clock.
 */
export function keptWorkspaces(runId?: string, any = false): WorkspaceInfo[] {
	const out: WorkspaceInfo[] = [];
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
			else
				for (const inner of readdirSync(dir, { withFileTypes: true }))
					if (inner.isDirectory() || inner.isSymbolicLink())
						take(join(dir, inner.name));
		}
	}
	return out;
}

const removing = new Map<string, Promise<unknown>>();

/** Marks `dir` as being removed until `work` settles, so a follow-up waits instead of resuming it. */
function whileRemoving<T>(dir: string, work: Promise<T>): Promise<T> {
	const done = work.finally(() => removing.delete(dir));
	removing.set(
		dir,
		done.catch(() => {}),
	);
	return done;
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
			const paths = isWorkspace(parent)
				? [parent]
				: readdirSync(parent, { withFileTypes: true })
						.filter((child) => child.isDirectory())
						.map((child) => join(parent, child.name));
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
						removeOrphanWorktree(path, LOCK_PREFIX, inspectOnly, stillOwned),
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

/** The user's own Remove on the run page: changes and all; the other guards still hold. */
export async function removeKeptWorkspace(
	dir: string,
): Promise<{ removed: boolean; reason: string }> {
	const run = runIdOf(dir);
	if (run && runs.has(run)) return { removed: false, reason: "live" };
	const [r] = await whileRemoving(
		dir,
		releaseWorkspace({
			...asWorkspace(dir),
			policy: {
				...policyForDir(dir),
				retention: { kind: "always-remove" },
			},
		}),
	);
	if (!r) return { removed: false, reason: "gone" };
	const reason = r.removed ? "removed-by-user" : r.reason;
	source.record([toRemoval(r, reason)]);
	const parent = dirname(dir);
	if (r.removed && runIdOf(parent) && readdirSync(parent).length === 0)
		rmSync(parent, { recursive: true, force: true });
	return { removed: r.removed, reason };
}
