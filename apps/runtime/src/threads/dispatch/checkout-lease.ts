// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A thread a person starts on a local git project may work in their own checkout (#1024). The checkout is borrowed: only read-only git ever runs on it,
 * and one lease per canonical working tree admits one live run at a time.
 */
import { randomUUID } from "node:crypto";
import { relative, resolve } from "node:path";
import type { BorrowedCheckout } from "@prismalens/wire";
import { LIVE_WORKFLOW_STATUSES } from "@prismalens/wire";
import { gitEnv } from "../../agents/harness/git-env.js";
import {
	GIT_PROBE_TIMEOUT_MS,
	GitMissingError,
	type GitOutput,
	GitSpawnError,
	type SpawnGitOptions,
	spawnGit,
} from "../../agents/harness/git-spawn.js";
import * as clock from "../../host/clock.js";
import { inBatches } from "../../host/in-batches.js";
import type { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { checkoutStatus } from "./checkout-status.js";
import {
	busyAt,
	CanonicalBusy,
	canonical,
	overlaps,
	sameAsDisk,
} from "./folder-lock.js";

export const CHECKOUT_BUSY =
	"A thread is already working in this checkout. Start this one in a new worktree instead.";

/** Said when only ended runs hold the checkout: their agents are not yet proven gone. */
export const CHECKOUT_HELD_BY_ENDED =
	"A thread that ended still holds this checkout until PrismaLens confirms its agent stopped, at most an hour. Start this one in a new worktree, or try again later.";

/** An ended run's lease is released after this, even when its agent cannot be proven gone. */
export const STALE_LEASE_MS = 60 * 60 * 1000;

type LeaseDb = Pick<Prisma.TransactionClient, "checkoutLease" | "thread">;

/** The only git subcommands that may run on a borrowed checkout; each reads, none writes. */
const READ_ONLY = new Set(["rev-parse", "status", "symbolic-ref"]);

/** Runs git; swapped in tests so a spy sees every call made on a checkout. */
export type GitRunner = (
	args: string[],
	opts: SpawnGitOptions,
) => Promise<GitOutput>;

let runner: GitRunner = spawnGit;
export function setCheckoutGit(next: GitRunner | null): void {
	runner = next ?? spawnGit;
}

/**
 * Leads every git call on a borrowed checkout: its own config may name an fsmonitor hook, which
 * `status` would run. An empty value turns it off on every git version (`false` reads as a path on old ones).
 */
export const NO_FSMONITOR = ["-c", "core.fsmonitor="] as const;

/** git on the user's checkout: a write is refused here, before git sees it (#1024). */
export async function checkoutGit(
	args: string[],
	cwd: string,
): Promise<GitOutput & { filtered?: boolean }> {
	const sub = args[0];
	const listing = sub === "worktree" && args[1] === "list";
	if (!sub || !(READ_ONLY.has(sub) || listing))
		return Promise.reject(
			new Error(`git ${sub ?? ""} never runs on a borrowed checkout`),
		);
	const status = sub === "status" ? await checkoutStatus(cwd) : null;
	try {
		const output = await runner([...NO_FSMONITOR, ...args], {
			cwd,
			// Optional locks off: a status here never writes the user's index (git-status(1)).
			env: status?.env ?? {
				...gitEnv({ source: "machine" }),
				GIT_OPTIONAL_LOCKS: "0",
			},
			timeoutMs: GIT_PROBE_TIMEOUT_MS,
		});
		return { ...output, ...(status?.hasFilters ? { filtered: true } : {}) };
	} finally {
		status?.close();
	}
}

/** The checkout could not be read just now (a busy or slow disk, no git): trying again may work, unlike a checkout that is gone. */
export class CheckoutUnreadable extends Error {}

/**
 * The working tree's top level that holds `folder`, as the disk names it. Null when git says
 * it is missing or not a work tree; a read that failed for another reason throws CheckoutUnreadable.
 */
export async function checkoutRoot(folder: string): Promise<string | null> {
	let top: string;
	try {
		top = (
			await checkoutGit(["rev-parse", "--show-toplevel"], folder)
		).stdout.trim();
	} catch (e) {
		if (e instanceof GitMissingError) throw new CheckoutUnreadable(e.message);
		if (e instanceof GitSpawnError && e.timedOut)
			throw new CheckoutUnreadable(
				"Reading your checkout timed out. Try again in a moment.",
			);
		return null;
	}
	if (!top) return null;
	try {
		const root = await canonical(top);
		// git just named this folder: no answer for it is a slow disk, not a missing checkout.
		if (root === null)
			throw new CheckoutUnreadable(
				"Reading your checkout timed out. Try again in a moment.",
			);
		return root;
	} catch (e) {
		if (e instanceof CanonicalBusy)
			throw new CheckoutUnreadable(
				"PrismaLens is busy reading folders. Try again in a moment.",
			);
		throw e;
	}
}

/** A checkout's other working trees, as `git worktree list --porcelain` names them. */
export interface CheckoutWorktree {
	path: string;
	branch: string | null;
}

/**
 * Parses `git worktree list --porcelain -z`, the main tree first; drops bare and prunable entries.
 * NUL ends each field and a double NUL each record, so a path holding a newline stays whole.
 */
export function parseWorktrees(porcelain: string): CheckoutWorktree[] {
	const trees = porcelain
		.split(/\0\0+/)
		.map((block) => block.split("\0").filter(Boolean))
		.filter((fields) => fields[0]?.startsWith("worktree "));
	return trees.flatMap((fields) => {
		if (fields.some((f) => f === "bare" || f.startsWith("prunable"))) return [];
		const path = (fields[0] ?? "").slice("worktree ".length);
		const ref = fields.find((f) => f.startsWith("branch "))?.slice(7);
		return [{ path, branch: ref?.replace(/^refs\/heads\//, "") ?? null }];
	});
}

/** Half of CANONICAL_MAX, so one long listing leaves room for a run's own folder checks. */
const TREES_AT_ONCE = 4;

/**
 * The checkout's other working trees, each at its canonical path. `folder` itself is left out by
 * path, so a project added at a linked worktree still lists the main checkout.
 */
export async function checkoutWorktrees(
	folder: string,
): Promise<CheckoutWorktree[]> {
	// Only `-z` (git 2.36+) names every path whole; without it a failed read is unread, never guessed.
	const out = await checkoutGit(
		["worktree", "list", "--porcelain", "-z"],
		folder,
	);
	const self = (await canonical(folder)) ?? folder;
	const trees = await inBatches(
		parseWorktrees(out.stdout),
		TREES_AT_ONCE,
		async (t) => ({ ...t, path: (await canonical(t.path)) ?? t.path }),
	);
	return trees.filter((t) => t.path !== self);
}

/**
 * Whether `path`, a checkout root, is still there and `repo`'s: its own checkout, or another
 * worktree of the same repository. A read that failed throws CheckoutUnreadable.
 */
export async function isCheckoutOf(
	repo: string,
	path: string,
): Promise<boolean> {
	const own = await checkoutRoot(repo);
	if (!own) return false;
	if (sameAsDisk(own, path)) return true;
	const now = await checkoutRoot(path);
	if (!now || !sameCheckout(now, path)) return false;
	// Git lists a deleted worktree's path until it is pruned, so another repository there is told by its git folder.
	const [ours, theirs] = await Promise.all([gitFolder(own), gitFolder(path)]);
	return sameAsDisk(ours, theirs);
}

/** The git folder every worktree of one repository shares. */
async function gitFolder(root: string): Promise<string> {
	try {
		const out = await checkoutGit(["rev-parse", "--git-common-dir"], root);
		const dir = resolve(root, out.stdout.trim());
		const real = await canonical(dir);
		if (real === null)
			throw new Error(
				"Reading your checkout timed out. Try again in a moment.",
			);
		return real;
	} catch (e) {
		throw new CheckoutUnreadable(e instanceof Error ? e.message : String(e));
	}
}

/** Counts from `git status --porcelain=v2`; no path or content is kept (#1024). */
export function dirtyCounts(porcelain: string): BorrowedCheckout["dirty"] {
	const dirty = { staged: 0, unstaged: 0, untracked: 0 };
	for (const line of porcelain.split("\n")) {
		if (line.startsWith("? ")) dirty.untracked++;
		else if (/^[12u] /.test(line)) {
			const xy = line.slice(2, 4);
			if (line[0] === "u") {
				dirty.unstaged++;
				continue;
			}
			if (xy[0] !== ".") dirty.staged++;
			if (xy[1] !== ".") dirty.unstaged++;
		}
	}
	return dirty;
}

/** The checkout as it stands: HEAD, the branch and counts of its changes. */
export async function checkoutState(root: string): Promise<BorrowedCheckout> {
	const head = (await checkoutGit(["rev-parse", "HEAD"], root)).stdout.trim();
	const branch = await checkoutGit(
		["symbolic-ref", "--quiet", "--short", "HEAD"],
		root,
	)
		.then((o) => o.stdout.trim() || null)
		.catch(() => null);
	const status = await checkoutGit(
		["status", "--porcelain=v2", "--untracked-files=normal"],
		root,
	);
	const dirty = dirtyCounts(status.stdout);
	if (status.filtered) dirty.unstaged = null;
	return { path: root, head, branch, dirty };
}

/**
 * Another run works in `path` or a folder nested with it: through a lease its agent still
 * holds, or as a plain folder's live run. Run inside the transaction that admits the run.
 */
export function checkoutBusy(
	db: LeaseDb,
	path: string,
	selfId: string,
): Promise<boolean> {
	return busyAt(db, path, selfId);
}

/** Takes the checkout's lease for `threadId`, once `checkoutBusy` found it free. */
export async function takeLease(
	db: LeaseDb,
	path: string,
	threadId: string,
): Promise<void> {
	const generation = randomUUID();
	await db.checkoutLease.upsert({
		where: { canonicalPath: path },
		create: { canonicalPath: path, threadId, generation },
		update: { threadId, generation, takenAt: clock.date() },
	});
}

/** The checkout a thread last leased, or null. */
export async function leasedBy(
	db: {
		checkoutLease: {
			findFirst(args: {
				where: { threadId: string };
				orderBy: { takenAt: "desc" };
				select: { canonicalPath: true };
			}): PromiseLike<{ canonicalPath: string } | null>;
		};
	},
	threadId: string,
): Promise<string | null> {
	const row = await db.checkoutLease.findFirst({
		where: { threadId },
		orderBy: { takenAt: "desc" },
		select: { canonicalPath: true },
	});
	return row?.canonicalPath ?? null;
}

/** Whether a run's agent is proven gone; `DispatchService.previousGone` kills what is left of it first. */
export type AgentGone = (
	threadId: string,
	acpSessionId: string | null,
	signal?: AbortSignal,
) => Promise<boolean>;

type LeaseRows = Pick<PrismaService, "checkoutLease" | "thread">;
type LeaseStore = LeaseRows & {
	$transaction<T>(
		fn: (tx: LeaseRows) => Promise<T>,
		options?: { timeout: number },
	): Promise<T>;
};

/** Reclaims ended runs under the database write lock, fencing both containment and deletion (#1066). */
export async function releaseIfGone(
	db: LeaseStore,
	gone: AgentGone,
	path: string | null = null,
	now: Date = clock.date(),
	containMs: number = CONTAINMENT_TIMEOUT_MS,
	stopping?: AbortSignal,
): Promise<{ released: number; failed: number }> {
	const rows = await db.checkoutLease.findMany();
	let released = 0;
	let failed = 0;
	let unfinished = 0;
	for (const r of rows) {
		if (stopping?.aborted) break;
		if (path && !overlaps(r.canonicalPath, path)) continue;
		// One lease that cannot be read or released must not keep the others.
		released += await db
			.$transaction(
				async (tx) => {
					const where = {
						canonicalPath: r.canonicalPath,
						threadId: r.threadId,
						generation: r.generation,
					};
					// A matching no-op write takes SQLite's writer lock before we inspect or contain a receipt.
					const { count } = await tx.checkoutLease.updateMany({
						where,
						data: { takenAt: r.takenAt },
					});
					if (!count) return 0;
					const run = await tx.thread.findUnique({
						where: { id: r.threadId },
						select: { status: true, acpSessionId: true, completedAt: true },
					});
					if (
						!run ||
						(LIVE_WORKFLOW_STATUSES as readonly string[]).includes(run.status)
					)
						return 0;
					const ended = (run.completedAt ?? r.takenAt).getTime();
					const stale = now.getTime() - ended >= STALE_LEASE_MS;
					if (stale)
						return (await tx.checkoutLease.deleteMany({ where })).count;
					const proof = await withinContainment(
						(signal) => gone(r.threadId, run.acpSessionId, signal),
						containMs,
						stopping,
					);
					if (proof === "timed-out") unfinished++;
					if (proof !== true) return 0;
					return (await tx.checkoutLease.deleteMany({ where })).count;
				},
				{ timeout: LEASE_TX_TIMEOUT_MS },
			)
			.catch(() => {
				failed++;
				return 0;
			});
	}
	// A containment cut off at its limit is retried like a failed release.
	return { released, failed: failed + unfinished };
}

/**
 * Containment runs inside the lease transaction, which fences it to this lease's
 * generation. It is bounded below the transaction's timeout: a timed-out rollback
 * would also undo other writes on the shared SQLite connection. Unfinished reads as not gone.
 */
const LEASE_TX_TIMEOUT_MS = 30_000;
export const CONTAINMENT_TIMEOUT_MS = 20_000;
async function withinContainment(
	contain: (signal: AbortSignal) => Promise<boolean>,
	ms = CONTAINMENT_TIMEOUT_MS,
	stopping?: AbortSignal,
): Promise<boolean | "timed-out"> {
	// The abort stops containment killing anything once the transaction stops fencing it.
	const stop = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let cut = () => {};
	const late = new Promise<"timed-out">((resolve) => {
		cut = () => {
			stop.abort();
			resolve("timed-out");
		};
		timer = clock.setTimeout(cut, ms);
		if (stopping?.aborted) cut();
		else stopping?.addEventListener("abort", cut, { once: true });
	});
	try {
		return await Promise.race([contain(stop.signal), late]);
	} finally {
		clock.clearTimeout(timer);
		stopping?.removeEventListener("abort", cut);
	}
}

/** Why `folder` is busy: a live run, or only ended runs still holding a lease. */
export async function busyReason(
	db: LeaseDb,
	folder: string,
	selfId?: string,
): Promise<string> {
	const held = await db.checkoutLease.findMany({
		where: selfId ? { threadId: { not: selfId } } : {},
		select: { canonicalPath: true, threadId: true },
	});
	const near = held.filter((l) => overlaps(l.canonicalPath, folder));
	if (!near.length) return CHECKOUT_BUSY;
	const runs = await db.thread.findMany({
		where: { id: { in: near.map((l) => l.threadId) } },
		select: { status: true },
	});
	return runs.every(
		(r) => !(LIVE_WORKFLOW_STATUSES as readonly string[]).includes(r.status),
	)
		? CHECKOUT_HELD_BY_ENDED
		: CHECKOUT_BUSY;
}

/** The run's agent has exited: its lease goes. */
export async function releaseLease(
	db: Pick<LeaseRows, "checkoutLease">,
	threadId: string,
): Promise<void> {
	await db.checkoutLease.deleteMany({ where: { threadId } });
}

/** Two canonical paths name one checkout; case folds where the disk does. */
export function sameCheckout(a: string, b: string): boolean {
	const fold = (p: string) =>
		process.platform === "win32" || process.platform === "darwin"
			? p.toLowerCase()
			: p;
	return relative(fold(a), fold(b)) === "";
}
