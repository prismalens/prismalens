// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the database keeps about a thread's worktrees, and the checks made before its next turn. */
import { branchAt } from "@prismalens/agent-host";
import {
	LIVE_WORKFLOW_STATUSES,
	type RunWorkspace,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import {
	borrowedPaths,
	readKept,
	removalsStored,
} from "../../core/harness/run-worktree.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	checkoutBusy,
	checkoutRoot,
	sameCheckout,
	takeLease,
} from "./checkout-lease.js";
import type { RunPorts } from "./run-ports.js";
import {
	goneReason,
	missingWorktrees,
	unreachableReason,
} from "./worktree-gone.js";

type Db = Pick<PrismaService, "investigation" | "threadRoot">;

export function parseWorkspace(
	json: string | null | undefined,
): RunWorkspace | undefined {
	try {
		return json
			? RunWorkspaceSchema.safeParse(JSON.parse(json)).data
			: undefined;
	} catch {
		return undefined;
	}
}

const GONE = { endReason: "folder_gone" } as const;

/** The run's ports onto a thread's repositories. */
export function worktreePorts(
	db: Db,
): Required<
	Pick<
		RunPorts,
		| "rootFailed"
		| "worktreesKept"
		| "branchesKept"
		| "keptWorktrees"
		| "worktreeGone"
	>
> {
	return {
		rootFailed: async (threadId, failed) => {
			await db.threadRoot.updateMany({
				where: failed ? { threadId, memberId: failed.memberId } : { threadId },
				data: { failure: failed?.reason ?? null },
			});
		},
		worktreesKept: async (id, dirs) => {
			await removalsStored();
			await db.investigation.updateMany({
				where: { id },
				data: { keptWorktrees: JSON.stringify(dirs) },
			});
		},
		branchesKept: (id) => recordBranches(db, id),
		keptWorktrees: (id) => keptWorktrees(db, id),
		worktreeGone: async (id, reason) => {
			await markGone(db, id, reason);
		},
	};
}

/** Each miss is another write to the same row in between, so a few tries outlast any of them. */
const RECORD_TRIES = 5;

/**
 * Keeps the branch each of the thread's folders is on, or was on as it was removed (`seen`), for
 * its row once the folder is gone. The recorded `branch` stays: a rebuild starts from it.
 */
export async function recordBranches(
	db: Pick<PrismaService, "investigation">,
	id: string,
	seen?: readonly { dir: string; branch: string | null }[],
): Promise<void> {
	const reads = new Map<string, ReturnType<typeof branchAt>>();
	const branchNow = (dir: string) => {
		const read = reads.get(dir) ?? branchAt(dir);
		reads.set(dir, read);
		return read;
	};
	for (let tried = 0; tried < RECORD_TRIES; tried++) {
		const row = await db.investigation.findUnique({
			where: { id },
			select: { workspace: true, updatedAt: true },
		});
		const ws = parseWorkspace(row?.workspace);
		if (!row || !ws || ws.layout === "folder" || ws.layout === "unmapped")
			return;
		const repos = await Promise.all(
			ws.repos.map(async (repo) => {
				const lastBranch = seen
					? seen.find((s) => sameCheckout(s.dir, repo.dir))?.branch
					: await branchNow(repo.dir);
				return lastBranch === undefined ? repo : { ...repo, lastBranch };
			}),
		);
		const workspace = JSON.stringify({ ...ws, repos });
		if (workspace === JSON.stringify(ws)) return;
		// Only over the row just read, and never as activity: that would unsettle the thread.
		const { count } = await db.investigation.updateMany({
			where: { id, workspace: row.workspace, updatedAt: row.updatedAt },
			data: { workspace, updatedAt: row.updatedAt },
		});
		if (count) return;
	}
	throw new Error("the thread's row kept changing");
}

export async function keptWorktrees(db: Db, id: string): Promise<string[]> {
	await removalsStored();
	const row = await db.investigation.findUnique({
		where: { id },
		select: { keptWorktrees: true },
	});
	return readKept(row?.keptWorktrees);
}

/** An ended thread reads Blocked until the person continues it or stops it; a live one is left alone. */
async function markGone(db: Db, id: string, reason: string): Promise<boolean> {
	const { count } = await db.investigation.updateMany({
		where: { id, status: { notIn: [...LIVE_WORKFLOW_STATUSES] } },
		data: { ...GONE, status: "failed", error: reason },
	});
	return count > 0;
}

/**
 * Why this thread's next turn cannot start, or null. A deleted worktree marks the thread, so its
 * card shows; one on a drive that does not answer only says to try again.
 */
export async function worktreeRefusal(
	db: Db,
	id: string,
): Promise<{ gone: boolean; message: string } | null> {
	const row = await db.investigation.findUnique({
		where: { id },
		select: { workspace: true },
	});
	const ws = parseWorkspace(row?.workspace);
	if (!ws) return null;
	const { gone, unreachable } = await missingWorktrees(ws, () =>
		keptWorktrees(db, id),
	);
	if (!gone.length && !unreachable.length) return null;
	if (unreachable.length)
		return { gone: false, message: unreachableReason(unreachable) };
	const message = goneReason(gone);
	await markGone(db, id, message);
	return { gone: true, message };
}

/** The person's checkouts this thread works in: from its workspace, else its first turn's leases. */
export async function recordedCheckouts(
	db: Pick<PrismaService, "investigation" | "checkoutLease">,
	id: string,
): Promise<string[]> {
	const inv = await db.investigation.findUnique({
		where: { id },
		select: { workspace: true },
	});
	const ws = parseWorkspace(inv?.workspace);
	if (ws) return borrowedPaths(ws);
	const held = await db.checkoutLease.findMany({
		where: { investigationId: id },
		orderBy: { takenAt: "asc" },
		select: { canonicalPath: true },
	});
	return held.map((l) => l.canonicalPath);
}

/** The first of these checkouts that no longer is where it was; a read that failed throws. */
export async function movedCheckout(
	paths: readonly string[],
): Promise<string | null> {
	for (const path of paths) {
		const now = await checkoutRoot(path);
		if (!now || !sameCheckout(now, path)) return path;
	}
	return null;
}

/** One order for every thread, so two that want the same checkouts never wait on each other. */
export const leaseOrder = (paths: readonly string[]): string[] =>
	[...new Set(paths)].sort((a, b) =>
		a.toLowerCase() < b.toLowerCase() ? -1 : 1,
	);

/** Takes every checkout's lease, or none: the first one in use is answered and the caller rolls back. */
export async function takeLeases(
	tx: Parameters<typeof checkoutBusy>[0],
	paths: readonly string[],
	id: string,
): Promise<string | null> {
	const ordered = leaseOrder(paths);
	for (const path of ordered) if (await checkoutBusy(tx, path, id)) return path;
	for (const path of ordered) await takeLease(tx, path, id);
	return null;
}
