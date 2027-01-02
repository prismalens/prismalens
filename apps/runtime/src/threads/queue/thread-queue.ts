// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash, randomUUID } from "node:crypto";
import {
	type AttachmentRef,
	isWorkflowLive,
	LIVE_WORKFLOW_STATUSES,
	type MessageHow,
	type MessageMove,
	type MessageOrigin,
	type MessageOriginKind,
	type MessageState,
	moveMessage,
	type NotSentReason,
	type Quote,
	type ReferenceRef,
	type WaitingReason,
} from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import type { Prisma, QueueItem } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import type { ItemExtras, ItemOpening } from "./run-queue.js";

export type QueueTx = Prisma.TransactionClient | PrismaService;

/** How long a taken-back message can still be put back. */
export const UNDO_TAKE_BACK_MS = 8_000;
const undoable = (endedAt: Date) =>
	endedAt.getTime() >= clock.now() - UNDO_TAKE_BACK_MS;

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

type Place = Pick<QueueItem, "nowOrder" | "nowBy" | "ordinal" | "place">;

const placeOf = (i: Pick<Place, "ordinal" | "place">) => i.place ?? i.ordinal;

/** Sent now by an agent, a connected app or PrismaLens, not by a person. */
export const cutInByAgent = (
	item: Pick<QueueItem, "nowOrder" | "nowBy">,
): boolean =>
	item.nowOrder !== null &&
	!!item.nowBy &&
	(JSON.parse(item.nowBy) as MessageOrigin).kind !== "person";

/** A person's Send now that no Stop or failed run has held since. */
export const sentNowByPerson = (
	item: Pick<QueueItem, "nowOrder" | "nowBy" | "passesHold">,
): boolean => item.passesHold && item.nowOrder !== null && !cutInByAgent(item);

const rank = (i: Place): number =>
	i.nowOrder === null ? 2 : cutInByAgent(i) ? 1 : 0;

/** One line for every sender, in the order stored or the one a person put them in. Sent now goes before it, a person's first, each in the order asked. */
export const queueOrder = (a: Place, b: Place): number =>
	rank(a) - rank(b) ||
	(a.nowOrder ?? 0) - (b.nowOrder ?? 0) ||
	placeOf(a) - placeOf(b);

/** The order the line goes in: an ordinary message goes between two agents' cut-ins, `lastCut` when one went last. */
export function turnsOf<T extends Place>(line: T[], lastCut: boolean): T[] {
	const sorted = [...line].sort(queueOrder);
	const cuts = sorted.filter(cutInByAgent);
	const persons = sorted.filter((i) => i.nowOrder !== null && !cutInByAgent(i));
	const ordinary = sorted.filter((i) => i.nowOrder === null);
	const turns = [...persons];
	let cutLast = lastCut && !persons.length;
	while (cuts.length && ordinary.length) {
		turns.push((cutLast ? ordinary : cuts).shift() as T);
		cutLast = !cutLast;
	}
	return [...turns, ...cuts, ...ordinary];
}

/** Whether `who` sent this item; a person may act on every one. */
const mayActOn = (
	who: MessageOrigin,
	item: Pick<QueueItem, "senderKind" | "senderId">,
): boolean =>
	who.kind === "person" ||
	(who.kind === item.senderKind && !!who.id && who.id === item.senderId);

/** The mark of a sender whose own Stop lets one message of its through; a person needs none. */
export const passOf = (by: MessageOrigin): string | null =>
	(by.kind === "thread" || by.kind === "child") && by.id
		? `thread:${by.id}`
		: null;

/** A stored time after `last`, also within one millisecond: what is compared or ordered by it must differ. */
const after = (last: Date | null | undefined, now: Date): Date =>
	last && last >= now ? new Date(last.getTime() + 1) : now;

/**
 * Holds a thread's line. A person's Stop takes over another's hold; nothing else changes one that
 * stands. What was sent past an earlier hold and still waits is held with the rest.
 */
export async function holdLine(
	tx: QueueTx,
	threadId: string,
	by: MessageOrigin,
	cause: PauseCause,
	now: Date = clock.date(),
): Promise<void> {
	const takesOver = by.kind === "person" && cause === "stop";
	const held = takesOver
		? await tx.thread.findUnique({
				where: { id: threadId },
				select: { pausedAt: true },
			})
		: null;
	await tx.thread.updateMany({
		where: { id: threadId, ...(takesOver ? {} : { pausedAt: null }) },
		data: {
			pausedAt: after(held?.pausedAt, now),
			pausedBy: JSON.stringify(by),
			pausedCause: cause,
			pausedPass: cause === "stop" ? passOf(by) : null,
		},
	});
	// In every state: one handed over or taken back can still return to the line.
	await tx.queueItem.updateMany({
		where: { threadId: threadId, passesHold: true },
		data: { passesHold: false },
	});
}

async function unpause(
	tx: QueueTx,
	threadId: string,
	only: Prisma.ThreadWhereInput = {},
): Promise<boolean> {
	const { count } = await tx.thread.updateMany({
		where: { AND: [{ id: threadId, pausedAt: { not: null } }, only] },
		data: {
			pausedAt: null,
			pausedBy: null,
			pausedCause: null,
			pausedPass: null,
		},
	});
	return count > 0;
}

/** A person starts something new on a thread whose line is empty: a hold on nothing ends. */
export async function endEmptyHold(
	tx: QueueTx,
	threadId: string,
): Promise<void> {
	const waits = await tx.queueItem.count({
		where: { threadId, state: "waiting" },
	});
	if (!waits) await unpause(tx, threadId);
}

/**
 * Whether this sender's message is the one its own Stop lets through: the first it sends after it,
 * and only that one.
 */
export async function usesPass(
	tx: QueueTx,
	threadId: string,
	sender: MessageOrigin,
): Promise<boolean> {
	const pass = passOf(sender);
	if (!pass) return false;
	const { count } = await tx.thread.updateMany({
		where: { id: threadId, pausedAt: { not: null }, pausedPass: pass },
		data: { pausedPass: null },
	});
	return count > 0;
}

/** Whose words a sender typed: PrismaLens writes none of these anew. */
const TYPED: readonly MessageOriginKind[] = ["person", "thread", "child"];

const NO_EDIT = { editId: null, editDraft: null } as const;

/** `gone`: the agent has it, or it was removed. `moved`: another device edits it now. */
export type EditRefusal = "gone" | "moved";

/** What an edit changes: a message's text and what goes with it. */
export interface ItemWords {
	text: string;
	attachments: AttachmentRef[];
	quotes: Quote[];
	references: ReferenceRef[];
	/** The text the quotes and references add for the agent. */
	addendum?: string | null;
}

/** A message inside a turn that an earlier one started: only such a hand-over can prove it was read. */
const MID_TURN = { canProveRead: true } as const;
const TURNS_OWN = { canProveRead: false } as const;
/** The agent has it and has not read it. */
const UNREAD = { ...MID_TURN, readAt: null, turnEndedAt: null } as const;

/** An attempt with this end is still open: the limit's resume sends its message again. */
export const LIMIT_CUT = "usage_limit";

/**
 * Every message a thread still has to get, from whoever sends it (#1334): one stored row each. A
 * state changes only by a move of the contract, compared with the stored state as it is written.
 */
export class ThreadQueue {
	private readonly checks = new Map<MessageOriginKind, HandOverCheck>();

	constructor(private readonly prisma: PrismaService) {}

	/** Asked right before a message of this sender is handed over. */
	checkBefore(sender: MessageOriginKind, check: HandOverCheck): void {
		this.checks.set(sender, check);
	}

	/**
	 * Stores a message at the end of the queue; a person's ends a hold. `replayed`: this request was
	 * stored before, and nothing was done now.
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
		if (sender.kind === "person" && kind === "message")
			await unpause(tx, item.threadId);
		const passes =
			(kind === "message" && (await usesPass(tx, item.threadId, sender))) ||
			(item.how === "interrupt" && sender.kind === "person");
		const row = await tx.queueItem.create({
			data: {
				id: item.id ?? randomUUID(),
				threadId: item.threadId,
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
					: { how: item.how ?? "after" }),
				...(passes ? { passesHold: true } : {}),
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
		return { item: row, replayed: false };
	}

	/**
	 * Whether a message sent to this thread now waits in its line: one that works, or whose line holds
	 * something, takes it. A hold on an empty line stops everyone but the person, whose message ends it.
	 */
	async takes(
		tx: QueueTx,
		threadId: string,
		sender: MessageOriginKind,
	): Promise<boolean> {
		if (await this.waits(threadId, tx)) return true;
		const row = await tx.thread.findUnique({
			where: { id: threadId },
			select: { status: true, pausedAt: true },
		});
		if (!row) return false;
		if (isWorkflowLive(row.status)) return true;
		if (row.pausedAt && sender !== "person") return true;
		// The last run said it ended while its job still closes: nothing can start yet, so the message waits.
		return !!(await tx.job.count({
			where: { threadId: threadId, status: "running" },
		}));
	}

	/** Whether anything waits in this thread's line. */
	async waits(threadId: string, tx: QueueTx = this.prisma): Promise<boolean> {
		return (
			(await tx.queueItem.count({
				where: { threadId: threadId, state: "waiting" },
			})) > 0
		);
	}

	/** Whether a message the person sent after the last run ended still waits. */
	async sentSinceEnd(threadId: string): Promise<boolean> {
		const job = await this.prisma.job.findUnique({
			where: { threadId },
			select: { finishedAt: true },
		});
		if (!job?.finishedAt) return false;
		return !!(await this.prisma.queueItem.count({
			where: {
				threadId,
				state: "waiting",
				kind: "message",
				senderKind: "person",
				createdAt: { gt: job.finishedAt },
			},
		}));
	}

	/** Threads whose line could go on: no run holds them, something waits that no hold stops, and nobody put them away. */
	async idleWithItems(): Promise<string[]> {
		const rows = await this.prisma.thread.findMany({
			where: {
				// A pending one may be between two runs; whoever starts it looks at its job.
				status: { not: "running" },
				archivedAt: null,
				deleteAt: null,
				OR: [
					{ pausedAt: null, queueItems: { some: { state: "waiting" } } },
					{ queueItems: { some: { state: "waiting", passesHold: true } } },
				],
			},
			select: { id: true },
		});
		return rows.map((r) => r.id);
	}

	/** What waits on this thread, in the order it goes if nothing in it is passed over. */
	async inTurn(threadId: string): Promise<QueueItem[]> {
		const line = await this.waiting(threadId);
		return turnsOf(
			line,
			line.some(cutInByAgent) &&
				(await this.lastWasCutIn(this.prisma, threadId)),
		);
	}

	/** What waits on this thread, by rank and then as stored. */
	async waiting(
		threadId: string,
		tx: QueueTx = this.prisma,
	): Promise<QueueItem[]> {
		const rows = await tx.queueItem.findMany({
			where: { threadId: threadId, state: "waiting", kind: "message" },
		});
		return rows.sort(queueOrder);
	}

	/**
	 * The item that would go now, or null. A held line lets only what passes its hold go, an archived thread
	 * nothing. One being edited, not due, waiting for a run while there is none, or held by its sender's
	 * check is passed over; the rest keep their order.
	 */
	async next(
		tx: Prisma.TransactionClient,
		threadId: string,
		opts: { running: boolean; pastHold?: boolean },
	): Promise<QueueItem | null> {
		const thread = await tx.thread.findFirst({
			where: { id: threadId, archivedAt: null, deleteAt: null },
			select: { pausedAt: true },
		});
		if (!thread) return null;
		const now = clock.date();
		let line = (await this.waiting(threadId, tx)).filter(
			(i) =>
				i.editId === null &&
				(!thread.pausedAt || i.passesHold || opts.pastHold),
		);
		// After an agent's cut-in the oldest ordinary message that can go is before the next one, so no stream of them holds it back.
		if (line.some(cutInByAgent) && (await this.lastWasCutIn(tx, threadId)))
			line = [
				...line.filter((i) => !cutInByAgent(i)),
				...line.filter(cutInByAgent),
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

	/** When a message is handed over: later than the thread's hand-overs before it. */
	private async handOverAt(tx: QueueTx, threadId: string): Promise<Date> {
		const last = await tx.queueAttempt.findFirst({
			where: { item: { threadId: threadId } },
			orderBy: { handedOverAt: "desc" },
			select: { handedOverAt: true },
		});
		return after(last?.handedOverAt, clock.date());
	}

	private async lastWasCutIn(tx: QueueTx, threadId: string): Promise<boolean> {
		const last = await tx.queueAttempt.findFirst({
			where: {
				item: { threadId: threadId },
				OR: [{ endCause: null }, { endCause: { not: "not_sent" } }],
			},
			orderBy: { handedOverAt: "desc" },
			select: { item: { select: { nowOrder: true, nowBy: true } } },
		});
		return !!last && cutInByAgent(last.item);
	}

	/** What the person picks for the run a waiting message opens, in place of what it held. */
	async reopen(id: string, opens: ItemOpening): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.findUnique({ where: { id } });
			if (item?.state !== "waiting") return;
			await tx.queueItem.update({
				where: { id },
				data: {
					extras: JSON.stringify({ ...JSON.parse(item.extras ?? "{}"), opens }),
				},
			});
		});
	}

	/** Whether the turn that runs now was started by an agent's Send now: no other agent's stops it. */
	async inAgentCutIn(threadId: string, tx: QueueTx): Promise<boolean> {
		const open = await tx.queueAttempt.findMany({
			where: { item: { threadId: threadId }, turnEndedAt: null, ...TURNS_OWN },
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
				threadId: threadId,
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
		const item = await this.prisma.$transaction(async (tx) => {
			const item = await this.next(tx, threadId, { running: at.running });
			if (!item || !(await this.move(tx, item.id, "hand_over"))) return null;
			// With the hand-over, so a Stop meant for the message before never reaches this one.
			await tx.job.updateMany({
				where: { id: at.jobId },
				data: { root: item.id },
			});
			await tx.queueAttempt.create({
				data: {
					itemId: item.id,
					jobId: at.jobId,
					turnSeq: at.turnSeq ?? null,
					handedOverAt: await this.handOverAt(tx, threadId),
				},
			});
			return item;
		});
		// The page's Stop names the message, so it hears of a new one at once.
		if (item) liveChanges.noteTopic("threadRuns", threadId);
		return item;
	}

	/**
	 * {@link claim} for the turn under way, which stays the message's that started it: a Stop still means
	 * that one. Null when the next message needs a turn of its own; none behind it goes first.
	 */
	async claimMidTurn(
		threadId: string,
		run: { jobId: string },
		fits: (item: QueueItem) => boolean,
	): Promise<QueueItem | null> {
		return this.prisma.$transaction(async (tx) => {
			const item = await this.next(tx, threadId, { running: true });
			if (!item || !fits(item)) return null;
			if (!(await this.move(tx, item.id, "hand_over"))) return null;
			await tx.queueAttempt.create({
				data: {
					itemId: item.id,
					jobId: run.jobId,
					...MID_TURN,
					handedOverAt: await this.handOverAt(tx, threadId),
				},
			});
			return item;
		});
	}

	/** The agent holds a message of {@link claimMidTurn}, and has not read it. */
	async took(itemId: string): Promise<void> {
		await this.prisma.queueAttempt.updateMany({
			where: { itemId, ...UNREAD },
			data: { takenAt: clock.date() },
		});
	}

	/** The model was given a message of {@link claimMidTurn}. */
	async read(itemId: string): Promise<void> {
		const { count } = await this.prisma.queueAttempt.updateMany({
			where: { itemId, ...UNREAD },
			data: { readAt: clock.date() },
		});
		const item = count ? await this.item(itemId) : null;
		if (item) liveChanges.noteTopic("threadRuns", item.threadId);
	}

	/** What the agent has and has not read yet, in the order handed over. */
	async unread(threadId: string): Promise<QueueItem[]> {
		const open = await this.prisma.queueAttempt.findMany({
			where: { item: { threadId, state: "handed_over" }, ...UNREAD },
			orderBy: { handedOverAt: "asc" },
			include: { item: true },
		});
		return open.map((a) => a.item);
	}

	/**
	 * Start-up, when no agent runs: what one was given inside a turn and had not read waits again. Returns
	 * what an agent was called with and never said it held: it may have read that, so it does not go again.
	 */
	async backUnread(): Promise<QueueItem[]> {
		return this.prisma.$transaction(async (tx) => {
			const unread = await tx.queueAttempt.findMany({
				where: { item: { state: "handed_over" }, ...UNREAD },
				orderBy: { handedOverAt: "asc" },
				include: { item: true },
			});
			const mayBeRead: QueueItem[] = [];
			for (const { item, turnSeq, takenAt } of unread)
				if (turnSeq !== null && takenAt === null) mayBeRead.push(item);
				else await this.giveBack(tx, item.id);
			await this.closeOpen(tx, MID_TURN);
			return mayBeRead;
		});
	}

	/** The run goes on with a message that never waited in the line. */
	async goesOnWith(
		messageId: string,
		run: { threadId: string; jobId: string },
	): Promise<void> {
		const { count } = await this.prisma.job.updateMany({
			where: {
				id: run.jobId,
				OR: [{ root: null }, { root: { not: messageId } }],
			},
			data: { root: messageId },
		});
		if (count) liveChanges.noteTopic("threadRuns", run.threadId);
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
			const item = await tx.queueItem.findFirst({
				where: { id: itemId, state: "handed_over" },
				select: { threadId: true },
			});
			if (!item) return false;
			await this.closeOpen(tx, { itemId });
			await tx.queueAttempt.create({
				data: {
					itemId,
					...turn,
					handedOverAt: await this.handOverAt(tx, item.threadId),
				},
			});
			return true;
		});
	}

	/** A rewind or a limit nobody will resume: the cut message isn't sent again. */
	async dropCut(tx: QueueTx, threadId: string): Promise<void> {
		await this.closeOpen(tx, {
			item: { threadId: threadId },
			endCause: LIMIT_CUT,
		});
	}

	/** The thread, which runs nothing, starts something new: no cut of an earlier turn is open any more. */
	async dropOpen(tx: QueueTx, threadId: string): Promise<void> {
		await this.closeOpen(tx, { item: { threadId: threadId } });
	}

	/** Start-up: a cut on an idle thread that no limit is left to resume is dropped. */
	async dropStrayCuts(): Promise<void> {
		const cut = await this.prisma.queueItem.findMany({
			where: {
				attempts: { some: { endCause: LIMIT_CUT, turnEndedAt: null } },
				thread: { status: { notIn: [...LIVE_WORKFLOW_STATUSES] } },
			},
			select: { threadId: true },
			distinct: ["threadId"],
		});
		for (const { threadId } of cut) {
			const wake = await this.prisma.threadWake.findFirst({
				where: { threadId, kind: "limit" },
				orderBy: { createdAt: "desc" },
				select: { state: true },
			});
			// Skipped is Blocked or given up: Retry now still resumes it.
			if (wake?.state !== "pending" && wake?.state !== "skipped")
				await this.dropCut(this.prisma, threadId);
		}
	}

	/**
	 * The last message a job began a turn with since `since`, and whether its turn is over; null when none
	 * was. One given back doesn't count: it waits again.
	 */
	async lastHandOver(
		jobId: string,
		since: Date,
	): Promise<{
		item: QueueItem;
		turnSeq: number | null;
		overAt: Date | null;
	} | null> {
		const last = await this.prisma.queueAttempt.findFirst({
			where: {
				jobId,
				handedOverAt: { gte: since },
				item: { state: "handed_over" },
				...TURNS_OWN,
			},
			orderBy: [{ handedOverAt: "desc" }, { turnSeq: "desc" }],
			include: { item: true },
		});
		if (!last) return null;
		const cut = last.endCause === "failed" || last.endCause === LIMIT_CUT;
		return {
			item: last.item,
			turnSeq: last.turnSeq,
			overAt: cut ? null : last.turnEndedAt,
		};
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
		if (cause === LIMIT_CUT) {
			await tx.queueAttempt.updateMany({
				where: { ...turn, turnEndedAt: null, ...TURNS_OWN },
				data: { endCause: cause },
			});
			// The agent read these: only the turn's own message is sent again.
			await this.settleAttempts(tx, { ...turn, ...MID_TURN }, "done");
		} else await this.settleAttempts(tx, turn, cause);
	}

	/** Opens an edit on a waiting message, in place of the one the person saw there, if any. */
	async openEdit(
		threadId: string,
		id: string,
		replaces: string | null,
	): Promise<QueueItem | EditRefusal> {
		return this.onEdit(threadId, id, replaces, async (tx) =>
			tx.queueItem.update({ where: { id }, data: { editId: randomUUID() } }),
		);
	}

	/** Stores the unfinished words of an open edit. */
	async keepEdit(
		threadId: string,
		id: string,
		editId: string,
		draft: ItemWords,
	): Promise<QueueItem | EditRefusal> {
		return this.onEdit(threadId, id, editId, (tx) =>
			tx.queueItem.update({
				where: { id },
				data: { editDraft: JSON.stringify(draft) },
			}),
		);
	}

	/** Ends an edit without saving. */
	async cancelEdit(
		threadId: string,
		id: string,
		editId: string,
	): Promise<QueueItem | EditRefusal> {
		return this.onEdit(threadId, id, editId, (tx) =>
			tx.queueItem.update({ where: { id }, data: NO_EDIT }),
		);
	}

	/** Changes what a waiting message says and ends its edit; `editId` is null when none was open. */
	async saveEdit(
		threadId: string,
		id: string,
		editId: string | null,
		words: Pick<ItemWords, "text"> & Partial<ItemWords>,
	): Promise<QueueItem | EditRefusal> {
		return this.onEdit(threadId, id, editId, (tx, item) => {
			const { text, ...with_ } = words;
			const { parts: _parts, ...kept } = JSON.parse(
				item.extras ?? "{}",
			) as Record<string, unknown>;
			return tx.queueItem.update({
				where: { id },
				data: {
					text,
					extras: JSON.stringify({ ...kept, ...with_ }),
					editedAt: clock.date(),
					...NO_EDIT,
				},
			});
		});
	}

	/** New text for a waiting message PrismaLens wrote itself; a person's edit of it, saved or open, stands. */
	async rewrite(threadId: string, id: string, text: string): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const where = { id, threadId: threadId, state: "waiting" };
			const item = await tx.queueItem.findFirst({ where });
			if (
				!item ||
				item.editedAt ||
				item.editId ||
				TYPED.includes(item.senderKind as MessageOriginKind)
			)
				return false;
			const { parts: _parts, ...extras } = JSON.parse(
				item.extras ?? "{}",
			) as ItemExtras;
			await tx.queueItem.update({
				where: { id },
				data: { text, extras: JSON.stringify(extras) },
			});
			return true;
		});
	}

	/** Runs `change` on a waiting message whose open edit is `held`, or says why not. */
	private async onEdit(
		threadId: string,
		id: string,
		held: string | null,
		change: (
			tx: Prisma.TransactionClient,
			item: QueueItem,
		) => Promise<QueueItem>,
	): Promise<QueueItem | EditRefusal> {
		return this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.findUnique({ where: { id } });
			if (item?.threadId !== threadId || item.state !== "waiting")
				return "gone";
			return item.editId === held ? change(tx, item) : "moved";
		});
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
				threadId: { in: threadIds },
				state: "waiting",
				senderKind: { in: jobs },
			},
			select: { id: true },
		});
		for (const { id } of rows) await this.move(tx, id, "take_back");
	}

	/** How a taken-back message stands: its undo still open, or gone for good; null for any other. */
	async removal(id: string): Promise<"undoable" | "final" | null> {
		const row = await this.item(id);
		if (row?.state !== "taken_back") return null;
		return row.endedAt && undoable(row.endedAt) ? "undoable" : "final";
	}

	/** Puts a taken-back message where it was, for a few seconds after. */
	async undoTakeBack(threadId: string, id: string): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const row = await tx.queueItem.findUnique({ where: { id } });
			if (!row?.endedAt || !undoable(row.endedAt)) return false;
			return this.move(tx, id, "undo_take_back", { threadId });
		});
	}

	/**
	 * A waiting message goes past the line, once the turn it stops has ended: a person's choice for any
	 * message, another sender's for its own. A person's also ends a hold, so the rest follows it.
	 * Pressed again, it keeps its place. One being edited is sent by saving it.
	 */
	async sendNow(
		threadId: string,
		id: string,
		by: MessageOrigin,
		/** Takes one its agent has back from it; false when the agent may have read it. */
		recall: () => boolean = () => true,
	): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.findUnique({ where: { id } });
			if (
				item?.threadId !== threadId ||
				item.editId !== null ||
				!mayActOn(by, item)
			)
				return false;
			// Unread in the turn this stops, it comes back to the line and goes as sent now.
			if (
				item.state !== "waiting" &&
				(!(await tx.queueAttempt.count({
					where: { itemId: id, ...UNREAD },
				})) ||
					!recall())
			)
				return false;
			const byPerson = by.kind === "person";
			if (byPerson) await unpause(tx, threadId);
			// A person's press on what an agent sent now, or on what a Stop held since, counts as a new one.
			const placed =
				item.nowOrder !== null &&
				!(byPerson && (cutInByAgent(item) || !item.passesHold));
			await tx.queueItem.update({
				where: { id },
				data: {
					dueAt: null,
					...(placed ? {} : await this.nowBy(tx, threadId, by)),
					...(!placed && byPerson ? { passesHold: true } : {}),
				},
			});
			return true;
		});
	}

	/**
	 * Puts a waiting message right before another, or last. The ones that wait their turn deal out the
	 * places they already have, so what is sent later still goes after them. False when either no
	 * longer waits its turn.
	 */
	async place(
		threadId: string,
		id: string,
		before: string | null,
	): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const line = (
				await tx.queueItem.findMany({
					where: { threadId, state: "waiting", nowOrder: null },
				})
			).sort(queueOrder);
			const item = line.find((i) => i.id === id);
			if (!item) return false;
			const rest = line.filter((i) => i !== item);
			const at = before ? rest.findIndex((i) => i.id === before) : rest.length;
			if (at < 0) return false;
			const places = line.map(placeOf);
			for (const [n, i] of rest.toSpliced(at, 0, item).entries())
				if (placeOf(i) !== places[n])
					await tx.queueItem.update({
						where: { id: i.id },
						data: { place: places[n] },
					});
			return true;
		});
	}

	private async nowBy(tx: QueueTx, threadId: string, by: MessageOrigin) {
		const last = await tx.queueItem.aggregate({
			where: { threadId: threadId },
			_max: { nowOrder: true },
		});
		return {
			how: "interrupt" as const,
			nowOrder: (last._max.nowOrder ?? 0) + 1,
			nowBy: JSON.stringify(by),
		};
	}

	async pause(
		threadId: string,
		by: MessageOrigin,
		cause: PauseCause,
		tx?: QueueTx,
	): Promise<void> {
		if (tx) return holdLine(tx, threadId, by, cause);
		await this.prisma.$transaction((t) => holdLine(t, threadId, by, cause));
	}

	async pauseOf(
		threadId: string,
		tx: QueueTx = this.prisma,
	): Promise<QueuePause | null> {
		const row = await tx.thread.findUnique({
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

	/** The failed message runs again: a failure's own hold ends, a Stop's stays. */
	async endFailedHold(tx: QueueTx, threadId: string): Promise<void> {
		await unpause(tx, threadId, { pausedCause: "failed_run" });
	}

	private async move(
		tx: QueueTx,
		id: string,
		move: MessageMove,
		opts: { threadId?: string; reason?: NotSentReason } = {},
	): Promise<boolean> {
		const row = await tx.queueItem.findUnique({
			where: { id },
			select: { state: true, threadId: true },
		});
		if (!row || (opts.threadId && row.threadId !== opts.threadId)) return false;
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
				...(move === "take_back" ? NO_EDIT : {}),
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
		which:
			| { itemId: string }
			| { jobId: string; turnSeq: number; canProveRead?: boolean },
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
