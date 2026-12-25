// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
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
// biome-ignore lint/style/useImportType: Nest DI needs the runtime class.
import { PrismaService } from "../../core/prisma/prisma.service.js";

export type QueueTx = Prisma.TransactionClient | PrismaService;

/** The switch on Settings, Previews that sends new messages through the line. */
export const QUEUE_PREVIEW = "message-queue";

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
	/** `interrupt` is Send now, a choice of the sender and never a default. */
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

type Place = Pick<QueueItem, "nowOrder" | "nowBy" | "ordinal">;

/** Sent now by an agent, a connected app or PrismaLens, not by a person. */
export const cutInByAgent = (
	item: Pick<QueueItem, "nowOrder" | "nowBy">,
): boolean =>
	item.nowOrder !== null &&
	!!item.nowBy &&
	(JSON.parse(item.nowBy) as MessageOrigin).kind !== "person";

const rank = (i: Place): number =>
	i.nowOrder === null ? 2 : cutInByAgent(i) ? 1 : 0;

/** One line for every sender, in the order stored. Sent now goes before it, a person's first, each in the order asked. */
export const queueOrder = (a: Place, b: Place): number =>
	rank(a) - rank(b) ||
	(a.nowOrder ?? 0) - (b.nowOrder ?? 0) ||
	a.ordinal - b.ordinal;

/** Whether `who` sent this item; a person may act on every one. */
const mayActOn = (
	who: MessageOrigin,
	item: Pick<QueueItem, "senderKind" | "senderId">,
): boolean =>
	who.kind === "person" ||
	(who.kind === item.senderKind && !!who.id && who.id === item.senderId);

/** An attempt with this end is still open: the limit's resume sends its message again. */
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
				extras: sender.link
					? JSON.stringify({ ...item.extras, senderLink: sender.link })
					: extras,
				...(item.how === "interrupt"
					? await this.nowBy(tx, item.threadId, sender)
					: { how: "after" }),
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
		if (sender.kind === "person" && kind === "message") {
			await this.unpause(tx, item.threadId);
			await this.dropCut(tx, item.threadId);
		}
		return { item: row, replayed: false };
	}

	/**
	 * Whether a message sent to this thread now waits in its line: `on` is the preview's switch. Off, only a
	 * line that still holds something takes more, so what is in it goes first.
	 */
	async takes(tx: QueueTx, threadId: string, on: boolean): Promise<boolean> {
		if (await this.waits(threadId, tx)) return true;
		if (!on) return false;
		const row = await tx.investigation.findUnique({
			where: { id: threadId },
			select: { status: true, pausedAt: true },
		});
		if (!row) return false;
		if (row.pausedAt || isWorkflowLive(row.status)) return true;
		// The last run said it ended while its job still closes: nothing can start yet, so the message waits.
		return !!(await tx.job.count({
			where: { investigationId: threadId, status: "running" },
		}));
	}

	/** Whether anything waits in this thread's line. */
	async waits(threadId: string, tx: QueueTx = this.prisma): Promise<boolean> {
		return (
			(await tx.queueItem.count({
				where: { investigationId: threadId, state: "waiting" },
			})) > 0
		);
	}

	/** Threads whose line could go on: no run holds them, something waits, and nobody paused or put them away. */
	async idleWithItems(): Promise<string[]> {
		const rows = await this.prisma.investigation.findMany({
			where: {
				// A pending one may be between two runs; whoever starts it looks at its job.
				status: { not: "running" },
				pausedAt: null,
				archivedAt: null,
				deleteAt: null,
				queueItems: { some: { state: "waiting" } },
			},
			select: { id: true },
		});
		return rows.map((r) => r.id);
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
	 * The item that would go now, or null. Nothing goes on a paused or archived thread. One that is not due, that waits for a run while there is
	 * none, or that its sender's check holds is passed over; the rest keep their order.
	 */
	async next(
		tx: Prisma.TransactionClient,
		threadId: string,
		opts: { running: boolean },
	): Promise<QueueItem | null> {
		const open = await tx.investigation.count({
			where: {
				id: threadId,
				pausedAt: null,
				archivedAt: null,
				deleteAt: null,
			},
		});
		if (!open) return null;
		const now = clock.date();
		let line = await this.waiting(threadId, tx);
		// After an agent's cut-in the oldest ordinary message goes before the next one, so no stream of them holds it back.
		if (
			line[0] &&
			cutInByAgent(line[0]) &&
			(await this.lastWasCutIn(tx, threadId))
		)
			line = [
				...line.filter((i) => i.nowOrder === null).slice(0, 1),
				...line.filter((i) => i.nowOrder !== null),
				...line.filter((i) => i.nowOrder === null).slice(1),
			];
		for (const item of line) {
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

	private async lastWasCutIn(tx: QueueTx, threadId: string): Promise<boolean> {
		const last = await tx.queueAttempt.findFirst({
			where: {
				item: { investigationId: threadId },
				OR: [{ endCause: null }, { endCause: { not: "not_sent" } }],
			},
			orderBy: { handedOverAt: "desc" },
			select: { item: { select: { nowOrder: true, nowBy: true } } },
		});
		return !!last && cutInByAgent(last.item);
	}

	/** Whether the turn that runs now was started by an agent's Send now: no other agent's stops it. */
	async inAgentCutIn(threadId: string, tx: QueueTx): Promise<boolean> {
		const open = await tx.queueAttempt.findMany({
			where: { item: { investigationId: threadId }, turnEndedAt: null },
			select: { item: { select: { nowOrder: true, nowBy: true } } },
		});
		return open.some((a) => cutInByAgent(a.item));
	}

	/** The message a usage limit cut: the limit's resume sends it again, before what waits. */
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
		at: { jobId: string; turnSeq?: number; running: boolean },
	): Promise<QueueItem | null> {
		return this.prisma.$transaction(async (tx) => {
			const item = await this.next(tx, threadId, { running: at.running });
			if (!item || !(await this.move(tx, item.id, "hand_over"))) return null;
			await tx.queueAttempt.create({
				data: {
					itemId: item.id,
					jobId: at.jobId,
					turnSeq: at.turnSeq ?? null,
					handedOverAt: clock.date(),
				},
			});
			return item;
		});
	}

	/** The turn that carries these messages, stored before the agent is called. */
	async atTurn(
		itemIds: string[],
		turn: { jobId: string; turnSeq: number },
	): Promise<void> {
		await this.prisma.queueAttempt.updateMany({
			where: { itemId: { in: itemIds }, jobId: turn.jobId, turnEndedAt: null },
			data: { turnSeq: turn.turnSeq },
		});
	}

	/** This process never began to write the prompt: the message waits again, in its old place. */
	async giveBack(
		tx: Prisma.TransactionClient,
		itemId: string,
	): Promise<boolean> {
		if (!(await this.move(tx, itemId, "give_back"))) return false;
		await this.settleAttempts(tx, { itemId }, "not_sent");
		return true;
	}

	/** {@link giveBack}, in a transaction of its own. */
	back(itemId: string): Promise<boolean> {
		return this.prisma.$transaction((tx) => this.giveBack(tx, itemId));
	}

	/** {@link turnEnded}, in a transaction of its own. */
	ended(
		turn: { jobId: string; turnSeq: number },
		cause: string,
	): Promise<void> {
		return this.prisma.$transaction((tx) => this.turnEnded(tx, turn, cause));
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

	/**
	 * A cut message goes to the agent again: what was open of it ends and a new attempt starts, together.
	 * False when the queue doesn't hold it as handed over.
	 */
	async handAgain(
		itemId: string,
		turn: { jobId: string; turnSeq: number },
	): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.count({
				where: { id: itemId, state: "handed_over" },
			});
			if (!item) return false;
			await this.closeOpen(tx, { itemId });
			await tx.queueAttempt.create({
				data: { itemId, ...turn, handedOverAt: clock.date() },
			});
			return true;
		});
	}

	/** A person's new message, a rewind or a limit nobody will resume: the cut message isn't sent again. */
	async dropCut(tx: QueueTx, threadId: string): Promise<void> {
		await this.closeOpen(tx, {
			item: { investigationId: threadId },
			endCause: LIMIT_CUT,
		});
	}

	/** The thread, which runs nothing, starts something new: no cut of an earlier turn is open any more. */
	async dropOpen(tx: QueueTx, threadId: string): Promise<void> {
		await this.closeOpen(tx, { item: { investigationId: threadId } });
	}

	/** Start-up: a cut on an idle thread that no limit is left to resume is dropped. */
	async dropStrayCuts(): Promise<void> {
		const cut = await this.prisma.queueItem.findMany({
			where: {
				attempts: { some: { endCause: LIMIT_CUT, turnEndedAt: null } },
				investigation: { status: { notIn: [...LIVE_WORKFLOW_STATUSES] } },
			},
			select: { investigationId: true },
			distinct: ["investigationId"],
		});
		for (const { investigationId } of cut) {
			const wake = await this.prisma.threadWake.findFirst({
				where: { investigationId, kind: "limit" },
				orderBy: { createdAt: "desc" },
				select: { state: true },
			});
			// Skipped is Blocked or given up: Retry now still resumes it.
			if (wake?.state !== "pending" && wake?.state !== "skipped")
				await this.dropCut(this.prisma, investigationId);
		}
	}

	/**
	 * The last message a job handed over since `since`, and whether its turn is over; null when none
	 * was. One given back doesn't count: it waits again.
	 */
	async lastHandOver(
		jobId: string,
		since: Date,
	): Promise<{ item: QueueItem; overAt: Date | null } | null> {
		const last = await this.prisma.queueAttempt.findFirst({
			where: {
				jobId,
				handedOverAt: { gte: since },
				item: { state: "handed_over" },
			},
			orderBy: [{ handedOverAt: "desc" }, { turnSeq: "desc" }],
			include: { item: true },
		});
		if (!last) return null;
		const cut = last.endCause === "failed" || last.endCause === LIMIT_CUT;
		return { item: last.item, overAt: cut ? null : last.turnEndedAt };
	}

	/** Of these ids, the messages the queue still has to get to the agent, or has with it now. */
	async holds(ids: string[]): Promise<Set<string>> {
		const rows = await this.prisma.queueItem.findMany({
			where: { id: { in: ids }, state: { in: ["waiting", "handed_over"] } },
			select: { id: true },
		});
		return new Set(rows.map((r) => r.id));
	}

	async item(id: string): Promise<QueueItem | null> {
		return this.prisma.queueItem.findUnique({ where: { id } });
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

	/** Takes back what these threads' schedules, wakes and PR watches left waiting, as those end; other senders' messages stay. */
	async takeBackJobs(tx: QueueTx, threadIds: string[]): Promise<void> {
		const jobs: MessageOriginKind[] = ["schedule", "wake", "pr"];
		const rows = await tx.queueItem.findMany({
			where: {
				investigationId: { in: threadIds },
				state: "waiting",
				senderKind: { in: jobs },
			},
			select: { id: true },
		});
		for (const { id } of rows) await this.move(tx, id, "take_back");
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

	/**
	 * A waiting message goes past the line, once the turn it stops has ended: a person's choice for any
	 * message, another sender's for its own. Only a person's ends a pause. Pressed again, it keeps its place.
	 */
	async sendNow(
		threadId: string,
		id: string,
		by: MessageOrigin,
	): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.findUnique({ where: { id } });
			if (
				item?.investigationId !== threadId ||
				item.state !== "waiting" ||
				!mayActOn(by, item)
			)
				return false;
			if (item.nowOrder === null)
				await tx.queueItem.update({
					where: { id },
					data: { ...(await this.nowBy(tx, threadId, by)), dueAt: null },
				});
			if (by.kind === "person") await this.unpause(tx, threadId);
			return true;
		});
	}

	private async nowBy(tx: QueueTx, threadId: string, by: MessageOrigin) {
		const last = await tx.queueItem.aggregate({
			where: { investigationId: threadId },
			_max: { nowOrder: true },
		});
		return {
			how: "interrupt" as const,
			nowOrder: (last._max.nowOrder ?? 0) + 1,
			nowBy: JSON.stringify(by),
		};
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

	/** {@link resume}, as part of what a person did instead of pressing Resume. */
	async unpause(tx: QueueTx, threadId: string): Promise<boolean> {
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

	/** Ends open attempts and keeps why they were cut. */
	private async closeOpen(
		tx: QueueTx,
		which: Prisma.QueueAttemptWhereInput,
	): Promise<void> {
		const now = clock.date();
		await tx.queueAttempt.updateMany({
			where: { ...which, turnEndedAt: null },
			data: { turnEndedAt: now, settledAt: now },
		});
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
