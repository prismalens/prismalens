// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What the database keeps about a thread's worktrees, and the checks made before its next turn. */
import {
	LIVE_WORKFLOW_STATUSES,
	type RunWorkspace,
	RunWorkspaceSchema,
} from "@prismalens/contracts";
import type { Prisma } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import {
	borrowedPaths,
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
		"rootFailed" | "worktreesKept" | "hasKeptWorktrees" | "worktreeGone"
	>
> {
	return {
		rootFailed: async (threadId, failed) => {
			await db.threadRoot.updateMany({
				where: failed ? { threadId, memberId: failed.memberId } : { threadId },
				data: { failure: failed?.reason ?? null },
			});
		},
		worktreesKept: async (id) => {
			await removalsStored();
			await db.investigation.updateMany({
				where: { id },
				data: { workspaceKeptAt: clock.date() },
			});
		},
		hasKeptWorktrees: (id) => hasKept(db, id),
		worktreeGone: async (id, reason) => {
			if (await hasKept(db, id, true)) await markGone(db, id, reason);
		},
	};
}

async function hasKept(db: Db, id: string, running = false): Promise<boolean> {
	await removalsStored();
	const row = await db.investigation.findUnique({
		where: { id },
		select: { workspaceKeptAt: true },
	});
	return running ? !!row : !!row?.workspaceKeptAt;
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
	const { gone, unreachable } = await missingWorktrees(ws);
	if (!gone.length && !unreachable.length) return null;
	if (!(await hasKept(db, id))) return null;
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
	tx: Pick<Prisma.TransactionClient, "checkoutLease" | "investigation">,
	paths: readonly string[],
	id: string,
): Promise<string | null> {
	const ordered = leaseOrder(paths);
	for (const path of ordered) if (await checkoutBusy(tx, path, id)) return path;
	for (const path of ordered) await takeLease(tx, path, id);
	return null;
}
