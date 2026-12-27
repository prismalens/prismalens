// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as clock from "../../host/clock.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { LIVE_SUB_STATES } from "../../threads/pr-subscriptions/ends.js";

/** The wakes a Stop holds: the agent's own, and those its jobs and PR subscriptions send. */
const HELD_KINDS = ["agent", "pr_watch", "pr_status", "cron", "command"];

/** Fires whose outcome can still change. */
export const OPEN_FIRES = ["waiting", "held"];

type Db = Pick<
	PrismaService,
	"threadWake" | "cronJob" | "cronFire" | "prSubscription" | "prDelivery"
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
	if (cancelled) await pauseForStop(prisma, threadId);
	stopping.delete(threadId);
}

/**
 * A Stop pauses what would start the thread again by itself, until Resume (#1334 L13): cron
 * jobs, PR subscriptions and wakes. Only rows there now are marked, so what a later turn
 * schedules still runs. Its waits for other threads end: they belong to the turn that stopped.
 */
export async function pauseForStop(
	prisma: Pick<PrismaService, "$transaction">,
	threadId: string,
	now: Date = clock.date(),
): Promise<void> {
	stopping.add(threadId);
	await prisma.$transaction(async (tx) => {
		const live = { threadId: threadId, stoppedAt: null };
		await tx.cronJob.updateMany({ where: live, data: { stoppedAt: now } });
		await tx.prSubscription.updateMany({
			where: { ...live, state: { in: [...LIVE_SUB_STATES] } },
			data: { stoppedAt: now },
		});
		await tx.cronFire.updateMany({
			where: { threadId: threadId, outcome: { in: OPEN_FIRES } },
			data: { outcome: "held", heldBy: "stop" },
		});
		await tx.threadWait.deleteMany({ where: { waiterId: threadId } });
		const wakes = await tx.threadWake.findMany({
			where: { ...live, state: "pending", kind: { in: HELD_KINDS } },
			select: { id: true, kind: true, payload: true },
		});
		for (const w of wakes) {
			// Not sent yet: its jobs and deliveries hold it, and a wake is built from them on Resume.
			if (isBuilt(w.kind) && !JSON.parse(w.payload ?? "{}").sentTo)
				await dropWake(tx, w.id, now);
			else
				await tx.threadWake.updateMany({
					where: { id: w.id, state: "pending" },
					data: { stoppedAt: now },
				});
		}
	});
}

/** A cron or PR wake is built from rows that outlive it. */
export const isBuilt = (kind: string) =>
	kind === "cron" || kind === "pr_status";

/** Ends a built wake that never reached the agent; its PR deliveries queue again, with no resend counted. */
export async function dropWake(
	tx: Pick<Db, "threadWake" | "prDelivery">,
	wakeId: string,
	now: Date,
): Promise<void> {
	const { count } = await tx.threadWake.updateMany({
		where: { id: wakeId, state: "pending" },
		data: { state: "cancelled", doneAt: now },
	});
	if (count)
		await tx.prDelivery.updateMany({
			where: { wakeId, state: "bundled" },
			data: { state: "queued", prevWakeId: wakeId, wakeId: null },
		});
}
