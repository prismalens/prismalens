// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
	type MessageHow,
	type MessageMove,
	type MessageOrigin,
	type MessageOriginKind,
	type MessageState,
	moveMessage,
	type NotSentReason,
	type WaitingReason,
} from "@prismalens/contracts";
import type { Prisma, QueueItem } from "@prismalens/database";
import * as clock from "../../core/clock.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";

export type QueueTx = Prisma.TransactionClient | PrismaService;

/** How long a taken-back message can still be put back. */
export const UNDO_TAKE_BACK_MS = 8_000;

export interface NewQueueItem {
	/** Given by a sender that must find its message again; otherwise made here. */
	id?: string;
	threadId: string;
	text: string;
	sender: MessageOrigin;
	kind?: "message" | "question";
	/** What a row says for a message no person typed. */
	label?: string;
	how?: MessageHow;
	/** Files, quotes, references and the agent choice that go with it, as JSON. */
	extras?: object;
	dueAt?: Date;
	/** The sender's own key: the same one again finds the first message. */
	requestId?: string;
	againOf?: string;
	wakeId?: string;
	threadMessageId?: string;
	cronJobId?: string;
	occurrence?: Date;
}

/** The same key came with another thread or message. */
export class QueueRequestConflict extends Error {
	constructor() {
		super("This message id was already used for another message.");
	}
}

export type PauseCause = "stop" | "failed_run";
export interface QueuePause {
	by: MessageOrigin;
	cause: PauseCause;
	since: Date;
}

/** Why an item may not go now, asked in the transaction that hands it over; null lets it go. */
export type HandOverCheck = (
	tx: Prisma.TransactionClient,
	item: QueueItem,
) => Promise<WaitingReason | null>;

/** One line for every sender, in the order stored; only Send now goes past it. */
export const queueOrder = (
	a: Pick<QueueItem, "how" | "ordinal">,
	b: Pick<QueueItem, "how" | "ordinal">,
): number =>
	Number(b.how === "interrupt") - Number(a.how === "interrupt") ||
	a.ordinal - b.ordinal;

/** Only a person can go past the line; every other sender's message joins it, whatever it asks. */
export const howFor = (
	sender: Pick<MessageOrigin, "kind">,
	asked: MessageHow = "after",
): MessageHow =>
	asked === "interrupt" && sender.kind === "person" ? "interrupt" : "after";

/** An attempt with this end is still open: its message goes again once the limit lifts. */
export const LIMIT_CUT = "usage_limit";

/**
 * Every message a thread still has to get, from whoever sends it (#1334): one stored row each. A
 * state changes only by a move of the contract, compared with the stored state as it is written.
 */
@Injectable()
export class ThreadQueue {
	private readonly checks = new Map<MessageOriginKind, HandOverCheck>();

	constructor(private readonly prisma: PrismaService) {}

	/** Asked right before a message of this sender is handed over. */
	checkBefore(sender: MessageOriginKind, check: HandOverCheck): void {
		this.checks.set(sender, check);
	}

	/**
	 * Stores a message at the end of the queue; a person's also ends a pause. `replayed`: this
	 * request was stored before, and nothing was done now.
	 */
	async add(
		tx: QueueTx,
		item: NewQueueItem,
	): Promise<{ item: QueueItem; replayed: boolean }> {
		const { sender } = item;
		const requestKey = item.requestId
			? `${sender.kind}:${sender.id ?? ""}:${item.requestId}`
			: null;
		const extras = item.extras ? JSON.stringify(item.extras) : null;
		const requestHash = createHash("sha256")
			.update(JSON.stringify([item.threadId, item.text, extras]))
			.digest("hex");
		if (requestKey) {
			const first = await tx.queueItem.findUnique({ where: { requestKey } });
			if (first) {
				if (first.requestHash !== requestHash) throw new QueueRequestConflict();
				return { item: first, replayed: true };
			}
		}
		const kind = item.kind ?? "message";
		const row = await tx.queueItem.create({
			data: {
				id: item.id ?? randomUUID(),
				investigationId: item.threadId,
				kind,
				senderKind: sender.kind,
				senderId: sender.id ?? null,
				senderName: sender.name ?? null,
				text: item.text,
				label: item.label ?? null,
				extras,
				how: howFor(sender, item.how),
				dueAt: item.dueAt ?? null,
				requestKey,
				requestHash: requestKey ? requestHash : null,
				againOf: item.againOf ?? null,
				wakeId: item.wakeId ?? null,
				threadMessageId: item.threadMessageId ?? null,
				cronJobId: item.cronJobId ?? null,
				occurrence: item.occurrence ?? null,
				createdAt: clock.date(),
			},
		});
		if (sender.kind === "person" && kind === "message")
			await this.unpause(tx, item.threadId);
		return { item: row, replayed: false };
	}

	/** What waits on this thread, in the order it goes. */
	async waiting(
		threadId: string,
		tx: QueueTx = this.prisma,
	): Promise<QueueItem[]> {
		const rows = await tx.queueItem.findMany({
			where: { investigationId: threadId, state: "waiting", kind: "message" },
		});
		return rows.sort(queueOrder);
	}

	/**
	 * The item that would go now, or null. Nothing goes on a paused thread, or before the message a
	 * usage limit cut. One that is not due, that waits for a run while there is
	 * none, or that its sender's check holds is passed over; the rest keep their order.
	 */
	async next(
		tx: Prisma.TransactionClient,
		threadId: string,
		opts: { running: boolean },
	): Promise<QueueItem | null> {
		if (await this.pauseOf(threadId, tx)) return null;
		if (await this.cutByLimit(threadId, tx)) return null;
		const now = clock.date();
		for (const item of await this.waiting(threadId, tx)) {
			if (item.dueAt && item.dueAt > now) continue;
			if (!opts.running && waitsForRun(item)) continue;
			const held = await this.checks.get(
				item.senderKind as MessageOriginKind,
			)?.(tx, item);
			if (held) {
				if (item.reason !== held)
					await tx.queueItem.updateMany({
						where: { id: item.id, state: "waiting" },
						data: { reason: held, reasonSince: now },
					});
				continue;
			}
			return item;
		}
		return null;
	}

	/** The message a usage limit cut, which goes again before anything that waits. */
	async cutByLimit(
		threadId: string,
		tx: QueueTx = this.prisma,
	): Promise<QueueItem | null> {
		return tx.queueItem.findFirst({
			where: {
				investigationId: threadId,
				state: "handed_over",
				attempts: { some: { endCause: LIMIT_CUT, turnEndedAt: null } },
			},
		});
	}

	/**
	 * Picks the next item and commits it to the agent in one transaction, right before the agent is
	 * called, so an edit, a Stop or a Send now made until then counts. Null: nothing may go.
	 */
	async claim(
		threadId: string,
		at: { jobId: string; turnSeq: number; running: boolean },
	): Promise<QueueItem | null> {
		return this.prisma.$transaction(async (tx) => {
			const item = await this.next(tx, threadId, { running: at.running });
			if (!item || !(await this.move(tx, item.id, "hand_over"))) return null;
			await tx.queueAttempt.create({
				data: {
					itemId: item.id,
					jobId: at.jobId,
					turnSeq: at.turnSeq,
					handedOverAt: clock.date(),
				},
			});
			return item;
		});
	}

	/** This process never began to write the prompt: the message waits again, in its old place. */
	async giveBack(tx: QueueTx, itemId: string): Promise<boolean> {
		if (!(await this.move(tx, itemId, "give_back"))) return false;
		await this.settleAttempts(tx, { itemId }, "not_sent");
		return true;
	}

	/** It will never reach the agent, and why. */
	async prevent(
		tx: QueueTx,
		itemId: string,
		reason: NotSentReason,
	): Promise<boolean> {
		if (!(await this.move(tx, itemId, "prevent", { reason }))) return false;
		await this.settleAttempts(tx, { itemId }, reason);
		return true;
	}

	/** Stores the end of one turn on the hand-overs it carried; a limit's cut leaves them open. */
	async turnEnded(
		tx: QueueTx,
		turn: { jobId: string; turnSeq: number },
		cause: string,
	): Promise<void> {
		if (cause === LIMIT_CUT)
			await tx.queueAttempt.updateMany({
				where: { ...turn, turnEndedAt: null },
				data: { endCause: cause },
			});
		else await this.settleAttempts(tx, turn, cause);
	}

	/** Changes a waiting message's text; false once it was handed over. */
	async edit(threadId: string, id: string, text: string): Promise<boolean> {
		const { count } = await this.prisma.queueItem.updateMany({
			where: { id, investigationId: threadId, state: "waiting" },
			data: { text },
		});
		return count > 0;
	}

	async takeBack(threadId: string, id: string): Promise<boolean> {
		return this.prisma.$transaction((tx) =>
			this.move(tx, id, "take_back", { threadId }),
		);
	}

	/** Puts a taken-back message where it was, for a few seconds after. */
	async undoTakeBack(threadId: string, id: string): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const row = await tx.queueItem.findUnique({ where: { id } });
			const since = clock.now() - UNDO_TAKE_BACK_MS;
			if (!row?.endedAt || row.endedAt.getTime() < since) return false;
			return this.move(tx, id, "undo_take_back", { threadId });
		});
	}

	/** A waiting message goes first, once the turn it stops has ended; it also ends a pause. */
	async sendNow(threadId: string, id: string): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const { count } = await tx.queueItem.updateMany({
				where: { id, investigationId: threadId, state: "waiting" },
				data: { how: "interrupt", dueAt: null },
			});
			if (count) await this.unpause(tx, threadId);
			return count > 0;
		});
	}

	/** A person's Stop takes over another's pause; nothing else changes one that stands. */
	async pause(
		threadId: string,
		by: MessageOrigin,
		cause: PauseCause,
		tx: QueueTx = this.prisma,
	): Promise<void> {
		const takesOver = by.kind === "person" && cause === "stop";
		await tx.investigation.updateMany({
			where: { id: threadId, ...(takesOver ? {} : { pausedAt: null }) },
			data: {
				pausedAt: clock.date(),
				pausedBy: JSON.stringify(by),
				pausedCause: cause,
			},
		});
	}

	/** False when nothing was paused: a second press changes nothing. */
	async resume(threadId: string): Promise<boolean> {
		return this.unpause(this.prisma, threadId);
	}

	async pauseOf(
		threadId: string,
		tx: QueueTx = this.prisma,
	): Promise<QueuePause | null> {
		const row = await tx.investigation.findUnique({
			where: { id: threadId },
			select: { pausedAt: true, pausedBy: true, pausedCause: true },
		});
		if (!row?.pausedAt) return null;
		return {
			by: row.pausedBy
				? (JSON.parse(row.pausedBy) as MessageOrigin)
				: { kind: "system" },
			cause: row.pausedCause === "failed_run" ? "failed_run" : "stop",
			since: row.pausedAt,
		};
	}

	private async unpause(tx: QueueTx, threadId: string): Promise<boolean> {
		const { count } = await tx.investigation.updateMany({
			where: { id: threadId, pausedAt: { not: null } },
			data: { pausedAt: null, pausedBy: null, pausedCause: null },
		});
		return count > 0;
	}

	private async move(
		tx: QueueTx,
		id: string,
		move: MessageMove,
		opts: { threadId?: string; reason?: NotSentReason } = {},
	): Promise<boolean> {
		const row = await tx.queueItem.findUnique({
			where: { id },
			select: { state: true, investigationId: true },
		});
		if (!row || (opts.threadId && row.investigationId !== opts.threadId))
			return false;
		const from = row.state as MessageState;
		const to = moveMessage(from, move);
		if (!to) return false;
		const now = clock.date();
		const { count } = await tx.queueItem.updateMany({
			where: { id, state: from },
			data: {
				state: to,
				reason: opts.reason ?? null,
				reasonSince: opts.reason ? now : null,
				endedAt: to === "waiting" || to === "handed_over" ? null : now,
			},
		});
		return count > 0;
	}

	private async settleAttempts(
		tx: QueueTx,
		which: { itemId: string } | { jobId: string; turnSeq: number },
		endCause: string,
	): Promise<void> {
		const now = clock.date();
		await tx.queueAttempt.updateMany({
			where: { ...which, turnEndedAt: null },
			data: { turnEndedAt: now, endCause, settledAt: now },
		});
	}
}

/** A pull request update set to "next pause" never starts a run by itself. */
function waitsForRun(item: Pick<QueueItem, "extras">): boolean {
	if (!item.extras) return false;
	return (
		(JSON.parse(item.extras) as { waitForRun?: unknown }).waitForRun === true
	);
}
