// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable } from "@nestjs/common";
import type { WakeKind } from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";

export type WakeState = "pending" | "done" | "skipped" | "cancelled";

export interface Wake {
	id: string;
	threadId: string;
	kind: WakeKind;
	at: Date;
	reason: string;
	payload: Record<string, unknown>;
	state: WakeState;
	attempts: number;
	createdAt: Date;
	doneAt: Date | null;
	/** Held by a Stop until Resume. */
	stoppedAt: Date | null;
}

type Row = Omit<Wake, "kind" | "payload" | "state"> & {
	kind: string;
	payload: string | null;
	state: string;
};

function toWake(row: Row): Wake {
	let payload: Record<string, unknown> = {};
	try {
		const parsed: unknown = row.payload ? JSON.parse(row.payload) : {};
		if (parsed && typeof parsed === "object")
			payload = parsed as Record<string, unknown>;
	} catch {
		payload = {};
	}
	return {
		...row,
		kind: row.kind as WakeKind,
		state: row.state as WakeState,
		payload,
	};
}

/**
 * The times PrismaLens takes a thread up again (#1024): one table, one pending
 * row per (thread, kind). Another kind's wake never replaces this one. Surface B
 * schedules `agent` and `pr_watch` wakes through this service.
 */
@Injectable()
export class WakesService {
	constructor(private readonly prisma: PrismaService) {}

	/** Replaces the thread's pending wake of the same kind, including when retries stop. */
	async schedule(
		threadId: string,
		kind: WakeKind,
		at: Date,
		reason: string,
		payload: Record<string, unknown> = {},
		attempts = 1,
		tx?: Pick<PrismaService, "threadWake">,
	): Promise<string> {
		// A stop is due immediately, so even one committed pending row can trigger an unwanted retry.
		const stopped =
			kind === "limit" && (payload.blocked === true || payload.gaveUp === true);
		const write = async (tx: Pick<PrismaService, "threadWake">) => {
			// An agent's own wakes each stand; every other kind has one pending.
			if (kind !== "agent")
				await tx.threadWake.updateMany({
					where: { threadId: threadId, kind, state: "pending" },
					data: { state: "cancelled", doneAt: clock.date() },
				});
			// `latest` goes by creation: two in one millisecond, or a clock set back, must not tie or invert.
			const prior = await tx.threadWake.findFirst({
				where: { threadId: threadId, kind },
				orderBy: { createdAt: "desc" },
				select: { createdAt: true },
			});
			const row = await tx.threadWake.create({
				data: {
					threadId: threadId,
					kind,
					createdAt: new Date(
						Math.max(clock.now(), (prior?.createdAt.getTime() ?? 0) + 1),
					),
					at,
					reason,
					payload: JSON.stringify(payload),
					attempts,
					...(stopped ? { state: "skipped", doneAt: at } : {}),
				},
			});
			return row.id;
		};
		return tx ? write(tx) : this.prisma.$transaction(write);
	}

	/**
	 * A command's end takes its thread up once: the wake carries the command's id, so a second
	 * one cannot be written. Several commands of a thread each have their own.
	 */
	async commandEnded(
		command: { id: string; threadId: string },
		reason: string,
		tx: Pick<PrismaService, "threadWake">,
	): Promise<void> {
		await tx.threadWake.create({
			data: { ...command, kind: "command", at: clock.date(), reason },
		});
	}

	/** The agent read how these commands ended before their wake reached it: nothing is left to say. */
	async commandsRead(ids: readonly string[]): Promise<void> {
		if (!ids.length) return;
		await this.prisma.threadWake.updateMany({
			where: {
				id: { in: [...ids] },
				kind: "command",
				state: "pending",
				payload: null,
			},
			data: {
				state: "skipped",
				doneAt: clock.date(),
				payload: JSON.stringify({ skipped: "read" }),
			},
		});
	}

	async pending(id: string): Promise<Wake | null> {
		const row = await this.prisma.threadWake.findUnique({ where: { id } });
		return row?.state === "pending" ? toWake(row) : null;
	}

	/** False when the wake was no longer pending. */
	async cancel(wakeId: string): Promise<boolean> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { id: wakeId, state: "pending" },
			data: { state: "cancelled", doneAt: clock.date() },
		});
		return count > 0;
	}

	/** Cancels the thread's pending wake of this kind; answers how many it cancelled. */
	async cancelKind(threadId: string, kind: WakeKind): Promise<number> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { threadId: threadId, kind, state: "pending" },
			data: { state: "cancelled", doneAt: clock.date() },
		});
		return count;
	}

	/**
	 * A thread's Blocked or given-up limit ends once a turn of its finishes without
	 * one (#1101): the stop no longer describes the thread.
	 */
	async retireStopped(threadId: string): Promise<number> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { threadId: threadId, kind: "limit", state: "skipped" },
			data: { state: "cancelled" },
		});
		return count;
	}

	/** Pending wakes whose time has come, oldest first; one missed while PrismaLens was off is due once. */
	async due(
		now: Date = clock.date(),
		after?: Pick<Wake, "at" | "id">,
		take = 50,
	): Promise<Wake[]> {
		const rows = await this.prisma.threadWake.findMany({
			where: {
				state: "pending",
				at: { lte: now },
				// A page after `after`, so wakes left pending never hide the ones behind them.
				...(after
					? {
							OR: [
								{ at: { gt: after.at } },
								{ at: after.at, id: { gt: after.id } },
							],
						}
					: {}),
			},
			orderBy: [{ at: "asc" }, { id: "asc" }],
			take,
		});
		return rows.map(toWake);
	}

	/** Ends a pending wake; false when another pass already ended it. */
	async finish(
		wakeId: string,
		state: Exclude<WakeState, "pending">,
		payload?: Record<string, unknown>,
		now: Date = clock.date(),
	): Promise<boolean> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { id: wakeId, state: "pending" },
			data: {
				state,
				doneAt: now,
				...(payload ? { payload: JSON.stringify(payload) } : {}),
			},
		});
		return count > 0;
	}

	/** Moves a pending wake later, keeping its attempts. */
	async defer(wakeId: string, at: Date): Promise<void> {
		await this.prisma.threadWake.updateMany({
			where: { id: wakeId, state: "pending" },
			data: { at },
		});
	}

	/** Rewrites a pending wake's payload; false when it is no longer pending. */
	async setPayload(
		wakeId: string,
		payload: Record<string, unknown>,
	): Promise<boolean> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { id: wakeId, state: "pending" },
			data: { payload: JSON.stringify(payload) },
		});
		return count > 0;
	}

	/** Rewrites a pending wake's text and payload; false when it is no longer pending (#1179 D18). */
	async rewrite(
		wakeId: string,
		reason: string,
		payload: Record<string, unknown>,
	): Promise<boolean> {
		const { count } = await this.prisma.threadWake.updateMany({
			where: { id: wakeId, state: "pending" },
			data: { reason, payload: JSON.stringify(payload) },
		});
		return count > 0;
	}

	/** The thread's latest wake of this kind, in any state. */
	async latest(
		threadId: string,
		kind: WakeKind,
		db: Pick<PrismaService, "threadWake"> = this.prisma,
	): Promise<Wake | null> {
		const row = await db.threadWake.findFirst({
			where: { threadId: threadId, kind },
			orderBy: { createdAt: "desc" },
		});
		return row ? toWake(row) : null;
	}

	/** How many wakes of this kind were admitted since `since`, across threads; an overdue one counts when it ran. */
	async firedSince(kind: WakeKind, since: Date): Promise<number> {
		return this.prisma.threadWake.count({
			where: { kind, state: "done", doneAt: { gte: since } },
		});
	}
}
