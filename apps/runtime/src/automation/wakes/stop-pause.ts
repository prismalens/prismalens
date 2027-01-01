// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import * as clock from "../../host/clock.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { LIVE_SUB_STATES } from "../../threads/pr-subscriptions/ends.js";

/** The wakes a Stop holds: the agent's own, and those its jobs and PR subscriptions send. */
const HELD_KINDS = ["agent", "pr_watch", "pr_status", "cron"];

/** Fires whose outcome can still change. */
export const OPEN_FIRES = ["waiting", "held"];

type Db = Pick<
	PrismaService,
	| "threadWake"
	| "cronJob"
	| "cronFire"
	| "prSubscription"
	| "prDelivery"
	| "threadWait"
	| "queueItem"
>;

/** Threads whose turn was asked to stop and has not ended yet. */
const stopping = new Set<string>();

/**
 * The turn ended. When a Stop ended it, what its agent scheduled between the Stop and the
 * end is paused too, or it would start the thread again at once.
 */
export async function turnEnded(
	prisma: Pick<PrismaService, "$transaction">,
	threadId: string,
	cancelled: boolean,
): Promise<void> {
	if (!stopping.has(threadId)) return;
	if (cancelled) await prisma.$transaction((tx) => pauseForStop(tx, threadId));
	stopping.delete(threadId);
}

/** Resume came before the stopped turn ended: its end holds nothing again. */
export const forgetStop = (threadId: string): boolean =>
	stopping.delete(threadId);

/**
 * A Stop pauses what would start the thread again by itself, until Resume (#1334 L13): cron
 * jobs, PR subscriptions and wakes. Only rows there now are marked, so what a later turn
 * schedules still runs. Its waits for other threads end: they belong to the turn that stopped.
 * Runs in the Stop's own transaction, before the line's waiting messages are taken back.
 */
export async function pauseForStop(
	tx: Db,
	threadId: string,
	now: Date = clock.date(),
): Promise<void> {
	stopping.add(threadId);
	const live = { threadId, stoppedAt: null };
	await tx.cronJob.updateMany({ where: live, data: { stoppedAt: now } });
	await tx.prSubscription.updateMany({
		where: { ...live, state: { in: [...LIVE_SUB_STATES] } },
		data: { stoppedAt: now },
	});
	await tx.cronFire.updateMany({
		where: { threadId, outcome: { in: OPEN_FIRES } },
		data: { outcome: "held", heldBy: "stop" },
	});
	await tx.threadWait.deleteMany({ where: { waiterId: threadId } });
	const wakes = await tx.threadWake.findMany({
		where: { ...live, state: "pending", kind: { in: HELD_KINDS } },
		select: { id: true, kind: true, payload: true },
	});
	const inLine = new Map(
		(
			await tx.queueItem.findMany({
				where: { id: { in: wakes.map((w) => w.id) } },
				select: { id: true, state: true },
			})
		).map((i) => [i.id, i.state]),
	);
	for (const w of wakes) {
		const sent = !!JSON.parse(w.payload ?? "{}").sentTo;
		const at = inLine.get(w.id);
		// The agent never had these. One its run took is settled when the turn ends, and one the
		// person removed ends as removed: dropped here, Resume would send it again.
		if (at === "waiting" || (!at && isBuilt(w.kind) && !sent))
			await dropWake(tx, w.id, now);
		else
			await tx.threadWake.updateMany({
				where: { id: w.id, state: "pending" },
				data: { stoppedAt: now },
			});
	}
}

/** A cron or PR wake is built from rows that outlive it. */
export const isBuilt = (kind: string) =>
	kind === "cron" || kind === "pr_status";

/**
 * Ends a held wake whose message never reached the agent, so that message reads as stopped. Resume
 * sends a new one: built again from its jobs or deliveries, with no resend counted, or this copy.
 * False when the wake was over, or with `held` when Resume had let it go meanwhile.
 */
export async function dropWake(
	tx: Pick<Db, "threadWake" | "prDelivery">,
	wakeId: string,
	now: Date,
	{ held = false }: { held?: boolean } = {},
): Promise<boolean> {
	const { count } = await tx.threadWake.updateMany({
		where: {
			id: wakeId,
			state: "pending",
			...(held ? { stoppedAt: { not: null } } : {}),
		},
		data: { state: "cancelled", doneAt: now },
	});
	if (!count) return false;
	const wake = await tx.threadWake.findUniqueOrThrow({ where: { id: wakeId } });
	if (isBuilt(wake.kind)) {
		await tx.prDelivery.updateMany({
			where: { wakeId, state: "bundled" },
			data: { state: "queued", prevWakeId: wakeId, wakeId: null },
		});
		return true;
	}
	// What the first message recorded about its own sending is not the copy's.
	const {
		sentTo: _s,
		inbound: _i,
		announced: _a,
		...payload
	} = JSON.parse(wake.payload ?? "{}");
	await tx.threadWake.create({
		data: {
			...wake,
			id: randomUUID(),
			state: "pending",
			doneAt: null,
			stoppedAt: now,
			payload: JSON.stringify(payload),
			// The latest wake of a kind goes by creation.
			createdAt: new Date(
				Math.max(now.getTime(), wake.createdAt.getTime() + 1),
			),
		},
	});
	return true;
}
