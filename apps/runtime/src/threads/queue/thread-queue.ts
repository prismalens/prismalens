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
	moveAtTurnEnd,
	moveMessage,
	type NotSentReason,
	type Quote,
	type ReferenceRef,
	type UnsureReason,
	type WaitingReason,
} from "@prismalens/wire";
import * as clock from "../../host/clock.js";
import type { Prisma, QueueAttempt, QueueItem } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { liveChanges } from "../../transport/live/live-changes.js";
import { opensWithOf } from "../dispatch/job-store.js";
import type { ItemExtras, ItemOpening } from "./run-queue.js";

export type QueueTx = Prisma.TransactionClient | PrismaService;

/** What Send now says for a message the agent kept, whose words its session holds already. */
const ANSWER_KEPT = {
	one: "Answer the message above.",
	more: "Answer the messages above.",
} as const;

/** An item that only starts the turn a kept message is answered in: it goes like a message, and no screen or count has it. */
export const KEPT_ASK = "kept_ask";
/** What goes to the agent as a turn of its own. */
const GOES = { in: ["message", KEPT_ASK] };

/** The switch on Settings, Previews that sends new messages through the line. */
export const QUEUE_PREVIEW = "message-queue";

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
	kind?: "message" | "question" | typeof STARTED;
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

/** Whose messages a person can edit: people's and agents' words, never what PrismaLens wrote for a job. */
export const EDITABLE: readonly MessageOriginKind[] = [
	"person",
	"thread",
	"child",
];

const NO_EDIT = { editId: null, editDraft: null } as const;

/** `gone`: the agent has it, or it can't be edited. `moved`: another device edits it now. */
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

/** An attempt with this end is still open: the limit's resume sends its message again. */
export const LIMIT_CUT = "usage_limit";
/** An attempt with this end never reached the agent. */
const NOT_WRITTEN = "not_sent";

/** What the end of its turn makes of a message in this state. */
const moveOf = (attempt: QueueAttempt, state: MessageState) =>
	moveAtTurnEnd({
		state,
		wentOn: !!attempt.wentOnAt,
		commandRun: !!attempt.commandRunAt,
		canShowProgress: attempt.canShowProgress,
	});

/** The kind of a message that started its run itself: never in the line, and resumed from its job. */
const STARTED = "started";

/** Why nobody can tell whether a message was read, when its turn never recorded an end. */
const unendedReason = (last: Pick<QueueAttempt, "endCause">): UnsureReason =>
	last.endCause === LIMIT_CUT ? "no_sign" : "restarted";

/** Says which message a run is at; false when a stop has it, or another run has its job. */
async function setRoot(
	tx: QueueTx,
	root: string,
	run: { jobId: string; claim: string },
): Promise<boolean> {
	const job = await tx.job.findFirst({
		where: { id: run.jobId, claimedBy: run.claim },
		select: { threadId: true },
	});
	if (!job) return false;
	const stopping = await tx.thread.count({
		where: { id: job.threadId, stopRequestedAt: { not: null } },
	});
	if (stopping) return false;
	await tx.job.update({ where: { id: run.jobId }, data: { root } });
	return true;
}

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
	 * Stores a message at the end of the queue, which never ends a hold. `replayed`: this request was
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
		const passes =
			(kind !== "question" && (await usesPass(tx, item.threadId, sender))) ||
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
	 * Whether a message sent to this thread now waits in its line: `on` is the preview's switch. Off, only a
	 * line that still holds something, or a stopped one, takes more. A hold on an empty line stops everyone
	 * but the person, whose message ends it.
	 */
	async takes(
		tx: QueueTx,
		threadId: string,
		on: boolean,
		sender: MessageOriginKind,
	): Promise<boolean> {
		if (await this.waits(threadId, tx)) return true;
		const row = await tx.thread.findUnique({
			where: { id: threadId },
			select: { status: true, pausedAt: true, pausedCause: true },
		});
		if (!row) return false;
		const live = isWorkflowLive(row.status);
		if (!live && row.pausedAt && sender !== "person") return true;
		if (!on) {
			// The person's Stop: held only once another thread writes, so wakes and Resume see no hold.
			if (
				live ||
				row.pausedCause !== "stop" ||
				(sender !== "thread" && sender !== "child")
			)
				return false;
			await holdLine(tx, threadId, { kind: "person" }, "stop");
			return true;
		}
		if (live) return true;
		// The last run said it ended while its job still closes: nothing can start yet, so the message waits.
		return !!(await tx.job.count({
			where: { threadId: threadId, status: "running" },
		}));
	}

	/** Notes a person's Stop that holds nothing: `pausedCause` with no `pausedAt`, until Continue or a new turn. */
	async markStopped(tx: QueueTx, threadId: string): Promise<void> {
		await tx.thread.updateMany({
			where: { id: threadId, pausedAt: null },
			data: { pausedCause: "stop" },
		});
	}

	async forgetStop(tx: QueueTx, threadId: string): Promise<void> {
		await tx.thread.updateMany({
			where: { id: threadId, pausedAt: null, pausedCause: "stop" },
			data: { pausedCause: null },
		});
	}

	/** Whether only the person may wake this thread. */
	async stoppedByPerson(threadId: string): Promise<boolean> {
		return !!(await this.prisma.thread.count({
			where: { id: threadId, pausedAt: null, pausedCause: "stop" },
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
			where: { threadId: threadId, state: "waiting", kind: GOES },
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

	/** Whether a message would go now to the run that holds this thread. */
	async wouldGo(threadId: string): Promise<boolean> {
		return this.prisma.$transaction(
			async (tx) => !!(await this.next(tx, threadId, { running: true })),
		);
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
				OR: [{ endCause: null }, { endCause: { not: NOT_WRITTEN } }],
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
			where: { item: { threadId: threadId }, turnEndedAt: null },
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
				kind: GOES,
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
		at: {
			jobId: string;
			claim?: string;
			turnSeq?: number;
			running: boolean;
			/** What else the next one must be; one that isn't keeps those behind it waiting. */
			only?: (item: QueueItem) => boolean;
			canProveRead?: boolean;
		},
	): Promise<QueueItem | null> {
		const item = await this.prisma.$transaction(async (tx) => {
			const item = await this.next(tx, threadId, { running: at.running });
			if (!item || at.only?.(item) === false) return null;
			// With the hand-over, so a stop meant for the turn before never reaches this message.
			if (
				at.running &&
				at.claim &&
				!(await setRoot(tx, item.id, { jobId: at.jobId, claim: at.claim }))
			)
				return null;
			// The line was put in another order since the run was started for its first message.
			if (!at.running && at.claim) {
				const job = await tx.job.findUnique({ where: { id: at.jobId } });
				if (job && opensWithOf(job.payload) !== item.id)
					await setRoot(tx, item.id, { jobId: at.jobId, claim: at.claim });
			}
			if (!(await this.move(tx, item.id, "hand_over"))) return null;
			await tx.queueAttempt.create({
				data: {
					itemId: item.id,
					jobId: at.jobId,
					turnSeq: at.turnSeq ?? null,
					handedOverAt: await this.handOverAt(tx, threadId),
					canShowProgress: true,
					...(at.canProveRead ? { canProveRead: true } : {}),
				},
			});
			return item;
		});
		// The page's Stop names the message, so it hears of a new one at once.
		if (item) liveChanges.noteTopic("threadRuns", threadId);
		return item;
	}

	/** The run goes on with a message sent into it; not once it was asked to stop. */
	async goesOnWith(
		messageId: string,
		run: { jobId: string; claim: string },
	): Promise<void> {
		const job = await this.prisma.$transaction(
			async (tx) =>
				(await setRoot(tx, messageId, run)) &&
				(await tx.job.findUnique({
					where: { id: run.jobId },
					select: { threadId: true },
				})),
		);
		if (job) liveChanges.noteTopic("threadRuns", job.threadId);
	}

	/** A message that starts its run itself, without waiting: stored so what became of it can be told. */
	async record(
		tx: QueueTx,
		item: Omit<NewQueueItem, "how" | "kind"> & { jobId: string },
	): Promise<void> {
		const { jobId, ...message } = item;
		const { item: row } = await this.add(tx, { ...message, kind: STARTED });
		await this.move(tx, row.id, "hand_over");
		await tx.queueAttempt.create({
			data: {
				itemId: row.id,
				jobId,
				handedOverAt: await this.handOverAt(tx, item.threadId),
				canShowProgress: true,
			},
		});
	}

	/** The agent took a further step since these were handed over. */
	async wentOn(
		itemIds: string[],
		turn: { jobId: string; turnSeq: number },
	): Promise<void> {
		await this.prisma.queueAttempt.updateMany({
			where: { itemId: { in: itemIds }, ...turn, wentOnAt: null },
			data: { wentOnAt: clock.date() },
		});
	}

	/** The agent said a request to its model held this message. */
	async proveRead(
		itemId: string,
		turn: { jobId: string; turnSeq: number },
	): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const now = clock.date();
			await tx.queueAttempt.updateMany({
				where: { itemId, ...turn, readAt: null },
				data: { readAt: now, wentOnAt: now },
			});
			await this.move(tx, itemId, "prove_read");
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
		// A resume that carries it with others has no one message to name.
		const doubted = await this.prisma.queueItem.findMany({
			where: { id: { in: itemIds }, state: "unsure" },
			select: { id: true },
		});
		for (const { id } of doubted) await this.handAgain(id, turn);
	}

	/** This process never began to write the prompt: the message waits again, in its old place. */
	async giveBack(
		tx: Prisma.TransactionClient,
		itemId: string,
		again = false,
	): Promise<boolean> {
		const own = await tx.queueItem.findUnique({
			where: { id: itemId },
			select: { kind: true },
		});
		if (own?.kind === STARTED) {
			// It never waited, so nothing takes it back: the conversation says it wasn't delivered.
			await this.settleAttempts(tx, { itemId }, NOT_WRITTEN);
			const cut = await tx.queueAttempt.findFirst({
				where: {
					itemId,
					turnSeq: { not: null },
					OR: [{ endCause: null }, { endCause: { not: NOT_WRITTEN } }],
				},
				orderBy: { handedOverAt: "desc" },
			});
			if (cut) await this.unsureUnlessSeen(tx, cut, { reason: "no_sign" });
			return false;
		}
		// The agent may have read it in the turn that was cut, so it stays cut.
		if (again) return false;
		if (!(await this.move(tx, itemId, "give_back"))) return false;
		await this.settleAttempts(tx, { itemId }, NOT_WRITTEN);
		return true;
	}

	/** {@link giveBack}, in a transaction of its own. */
	back(itemId: string, again = false): Promise<boolean> {
		return this.prisma.$transaction((tx) => this.giveBack(tx, itemId, again));
	}

	/** {@link turnEnded}, in a transaction of its own. */
	ended(
		turn: { jobId: string; turnSeq: number },
		cause: string,
		commandRan = false,
		kept = false,
	): Promise<void> {
		return this.prisma.$transaction((tx) =>
			this.turnEnded(tx, turn, cause, commandRan, kept),
		);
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
			await this.move(tx, itemId, "hand_again");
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
					canShowProgress: true,
				},
			});
			return true;
		});
	}

	/** A limit nobody will resume: the cut message isn't sent again by itself. */
	async dropCut(tx: QueueTx, threadId: string): Promise<void> {
		await this.giveUp(tx, {
			item: { threadId: threadId },
			endCause: LIMIT_CUT,
		});
	}

	/**
	 * The thread, which runs nothing, starts something new: no cut of an earlier turn is open any more,
	 * so what its agent gave no sign of having read is a person's to send again. `carried` goes with it.
	 */
	async dropOpen(
		tx: QueueTx,
		threadId: string,
		carried: string[] = [],
	): Promise<void> {
		await this.giveUp(tx, {
			item: { threadId: threadId },
			itemId: { notIn: carried },
		});
	}

	private async giveUp(
		tx: QueueTx,
		which: Prisma.QueueAttemptWhereInput,
	): Promise<void> {
		const open = await this.openOf(tx, which);
		await this.closeOpen(tx, which);
		for (const a of open)
			await this.unsureUnlessSeen(tx, a, {
				reason: a.endCause === LIMIT_CUT ? "no_sign" : "restarted",
			});
	}

	/** The hand-overs still open. A run that ended before its first turn never gave its own message to the agent. */
	private async openOf(
		tx: QueueTx,
		which: Prisma.QueueAttemptWhereInput,
	): Promise<QueueAttempt[]> {
		return tx.queueAttempt.findMany({
			where: {
				...which,
				turnEndedAt: null,
				NOT: { turnSeq: null, item: { kind: STARTED } },
			},
		});
	}

	/** Start-up ended this thread's run: the message shows what isn't known, and stays open for Resume. */
	async cutAtStart(threadId: string, stopped: boolean): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const open = await this.openOf(tx, {
				item: { threadId: threadId },
				endCause: null,
			});
			for (const a of open)
				await this.unsureUnlessSeen(tx, a, {
					reason: stopped ? "stopped" : "restarted",
				});
		});
	}

	/** Its turn is over: a message the agent could have shown progress on, and didn't, may not have been read. */
	private async unsureUnlessSeen(
		tx: QueueTx,
		attempt: QueueAttempt,
		why: { reason: UnsureReason; by?: string },
	): Promise<void> {
		const item = await tx.queueItem.findUnique({
			where: { id: attempt.itemId },
			select: { state: true, extras: true },
		});
		const move = moveOf(attempt, item?.state as MessageState);
		if (!item || !move || (await this.wasSeen(tx, attempt.itemId))) return;
		await this.move(tx, attempt.itemId, move, { reason: why.reason });
		if (why.by)
			await tx.queueItem.update({
				where: { id: attempt.itemId },
				data: {
					extras: JSON.stringify({
						...JSON.parse(item.extras ?? "{}"),
						stoppedBy: why.by,
					}),
				},
			});
	}

	/** Whether any turn that carried it showed a sign: a cut turn runs again, and what it showed before still holds. */
	private async wasSeen(tx: QueueTx, itemId: string): Promise<boolean> {
		return !!(await tx.queueAttempt.count({
			where: {
				itemId,
				OR: [{ wentOnAt: { not: null } }, { commandRunAt: { not: null } }],
			},
		}));
	}

	/** Who ended the turn that was stopped, when it wasn't the person: a Stop's sender, or whose Send now cut in. */
	private async stopperOf(
		tx: QueueTx,
		threadId: string,
	): Promise<string | undefined> {
		const pause = await this.pauseOf(threadId, tx);
		const cutIn = (await this.waiting(threadId, tx)).find((i) => i.nowBy);
		const by =
			pause?.cause === "stop"
				? pause.by
				: cutIn?.nowBy
					? (JSON.parse(cutIn.nowBy) as MessageOrigin)
					: null;
		if (!by || by.kind === "person") return undefined;
		return by.name ?? (by.kind === "system" ? "PrismaLens" : "Another thread");
	}

	/** What went into the turn that runs, until its agent says it read it or goes on after it, oldest first. */
	async handed(threadId: string): Promise<(QueueItem & { handedAt: Date })[]> {
		const open = await this.prisma.queueAttempt.findMany({
			where: {
				item: {
					threadId: threadId,
					state: "handed_over",
					kind: { not: KEPT_ASK },
				},
				canProveRead: true,
				readAt: null,
				wentOnAt: null,
				turnEndedAt: null,
			},
			orderBy: { handedOverAt: "asc" },
			include: { item: true },
		});
		return open.map((a) => ({ ...a.item, handedAt: a.handedOverAt }));
	}

	/** What the agent may not have read and nobody has dealt with yet, oldest first. */
	async unsure(threadId: string): Promise<(QueueItem & { handedAt: Date })[]> {
		const rows = await this.prisma.queueItem.findMany({
			where: {
				threadId: threadId,
				state: "unsure",
				kind: { not: KEPT_ASK },
				endedAt: null,
			},
			include: { attempts: { orderBy: { handedOverAt: "desc" }, take: 1 } },
			orderBy: { ordinal: "asc" },
		});
		return rows.map(({ attempts, ...item }) => ({
			...item,
			handedAt: attempts[0]?.handedOverAt ?? item.createdAt,
		}));
	}

	/** The message a person knows this item by: for the line that asks for a kept one, that one. */
	async shownAs(item: QueueItem): Promise<QueueItem> {
		let of: QueueItem | null = item;
		while (of?.kind === KEPT_ASK)
			of = of.againOf ? await this.item(of.againOf) : null;
		return of ?? item;
	}

	/** Nothing is sent; the row goes. False when it was dealt with already. */
	async dismiss(threadId: string, id: string): Promise<boolean> {
		const { count } = await this.prisma.queueItem.updateMany({
			where: {
				id,
				threadId: threadId,
				state: "unsure",
				endedAt: null,
			},
			data: { endedAt: clock.date() },
		});
		return count > 0;
	}

	/** What was sent again in this thread, by the first message's id. */
	async sentAgain(threadId: string): Promise<string[]> {
		const copies = await this.prisma.queueItem.findMany({
			where: { threadId: threadId, againOf: { not: null } },
			select: { againOf: true },
			orderBy: { ordinal: "asc" },
		});
		return copies.flatMap((c) => c.againOf ?? []);
	}

	/** A turn starts, and its prompt holds what the agent kept: nobody has to send that any more. */
	async keptGo(threadId: string, tx: QueueTx = this.prisma): Promise<number> {
		const { count } = await tx.queueItem.updateMany({
			where: {
				threadId: threadId,
				state: "unsure",
				reason: "kept",
				endedAt: null,
			},
			data: { endedAt: clock.date() },
		});
		return count;
	}

	/**
	 * A copy of what the agent may not have read, or went on after without a word on it, first in line;
	 * the copy's id, or null when it was dealt with already. What the agent kept is asked for instead,
	 * all of it at once: its session holds the words.
	 */
	async sendAgain(
		threadId: string,
		id: string,
		opens?: ItemOpening,
	): Promise<string | null> {
		return this.prisma.$transaction(async (tx) => {
			const { count } = await tx.queueItem.updateMany({
				where: {
					id,
					threadId: threadId,
					endedAt: null,
					OR: [
						{ state: "unsure" },
						{
							state: "handed_over",
							senderKind: "person",
							attempts: {
								some: {
									canProveRead: true,
									wentOnAt: { not: null },
									readAt: null,
								},
							},
						},
					],
				},
				data: { endedAt: clock.date() },
			});
			if (!count) return null;
			const was = await tx.queueItem.findUniqueOrThrow({ where: { id } });
			const kept =
				was.kind !== KEPT_ASK &&
				was.state === "unsure" &&
				was.reason === "kept";
			const more = kept ? await this.keptGo(threadId, tx) : 0;
			const { stoppedBy: _by, ...extras } = JSON.parse(was.extras ?? "{}");
			const { nowOrder, nowBy } = await this.nowBy(tx, threadId, {
				kind: "person",
			});
			const copy = await tx.queueItem.create({
				data: {
					id: randomUUID(),
					threadId: threadId,
					...(kept
						? {
								kind: KEPT_ASK,
								senderKind: "person",
								text: more ? ANSWER_KEPT.more : ANSWER_KEPT.one,
								createdAt: clock.date(),
							}
						: {
								kind: was.kind === KEPT_ASK ? KEPT_ASK : "message",
								senderKind: was.senderKind,
								senderId: was.senderId,
								senderName: was.senderName,
								text: was.text,
								label: was.label,
								// Its age is that of the words, which the agent is told.
								createdAt: was.createdAt,
								editedAt: was.editedAt,
							}),
					extras: JSON.stringify({
						...(kept ? {} : extras),
						...(opens ? { opens } : {}),
					}),
					how: "after",
					nowOrder,
					nowBy,
					passesHold: true,
					againOf: id,
				},
			});
			return copy.id;
		});
	}

	/** The message {@link unreadOf} names, or null; stores nothing. */
	async unreadItem(
		threadId: string,
		jobId: string,
	): Promise<(QueueItem & { handedAt: Date }) | null> {
		const last = await this.lastTurnOf(this.prisma, threadId, jobId);
		if (!last) return null;
		const { item, handedOverAt: handedAt } = last;
		if (item.state === "unsure")
			return item.endedAt ? null : { ...item, handedAt };
		if (
			last.turnEndedAt ||
			!moveOf(last, item.state as MessageState) ||
			(await this.wasSeen(this.prisma, last.itemId))
		)
			return null;
		return { ...item, handedAt, reason: unendedReason(last) };
	}

	/** The hand-over of the last turn this job began; null when its prompt was never written. */
	private async lastTurnOf(tx: QueueTx, threadId: string, jobId: string) {
		const last = await tx.queueAttempt.findFirst({
			where: {
				jobId,
				item: { threadId: threadId },
				turnSeq: { not: null },
			},
			orderBy: [{ handedOverAt: "desc" }, { turnSeq: "desc" }],
			include: { item: true },
		});
		return last?.endCause === NOT_WRITTEN ? null : last;
	}

	/** The message this job's last turn carried, when that turn is over and its agent gave no sign of reading it. */
	async unreadOf(threadId: string, jobId: string): Promise<string | null> {
		return this.prisma.$transaction(async (tx) => {
			const last = await this.lastTurnOf(tx, threadId, jobId);
			if (!last) return null;
			if (!last.turnEndedAt)
				await this.unsureUnlessSeen(tx, last, {
					reason: unendedReason(last),
				});
			const row = await tx.queueItem.count({
				where: { id: last.itemId, state: "unsure", endedAt: null },
			});
			return row ? last.itemId : null;
		});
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
	 * The last message a job handed over since `since`, and whether its turn is over; null when none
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
				item: { kind: GOES, state: { in: ["handed_over", "unsure"] } },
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
			where: {
				id: { in: ids },
				kind: GOES,
				state: { in: ["waiting", "handed_over"] },
			},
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
		commandRan = false,
		kept = false,
	): Promise<void> {
		const which = { ...turn, turnEndedAt: null };
		if (cause === LIMIT_CUT) {
			await tx.queueAttempt.updateMany({
				where: which,
				data: { endCause: cause },
			});
			return;
		}
		if (commandRan)
			await tx.queueAttempt.updateMany({
				where: which,
				data: { commandRunAt: clock.date() },
			});
		const ending = await tx.queueAttempt.findMany({
			where: which,
			include: { item: { select: { threadId: true } } },
		});
		await this.settleAttempts(tx, turn, cause);
		for (const a of ending) {
			const by =
				cause === "stopped"
					? await this.stopperOf(tx, a.item.threadId)
					: undefined;
			await this.unsureUnlessSeen(tx, a, {
				reason: kept ? "kept" : cause === "stopped" ? "stopped" : "no_sign",
				...(by ? { by } : {}),
			});
		}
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

	/** New text for a waiting message PrismaLens wrote itself, which nobody edits. */
	async rewrite(threadId: string, id: string, text: string): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const where = { id, threadId: threadId, state: "waiting" };
			const item = await tx.queueItem.findFirst({ where });
			if (!item || EDITABLE.includes(item.senderKind as MessageOriginKind))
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
			if (
				item?.threadId !== threadId ||
				item.state !== "waiting" ||
				!EDITABLE.includes(item.senderKind as MessageOriginKind)
			)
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
	 * message, another sender's for its own. A person's also passes a hold, which stays on the rest.
	 * Pressed again, it keeps its place. One being edited is sent by saving it.
	 */
	async sendNow(
		threadId: string,
		id: string,
		by: MessageOrigin,
	): Promise<boolean> {
		return this.prisma.$transaction(async (tx) => {
			const item = await tx.queueItem.findUnique({ where: { id } });
			if (
				item?.threadId !== threadId ||
				item.state !== "waiting" ||
				item.editId !== null ||
				!mayActOn(by, item)
			)
				return false;
			const byPerson = by.kind === "person";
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

	/** False when nothing was held, or not by the hold of `since`: a late press releases no newer Stop. */
	async resume(
		threadId: string,
		since?: Date,
		tx: QueueTx = this.prisma,
	): Promise<boolean> {
		const lifted = await this.unpause(
			tx,
			threadId,
			since ? { pausedAt: since } : {},
		);
		if (!since) await this.forgetStop(tx, threadId);
		return lifted;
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

	/** A person starts a new turn on a thread whose line is empty: a hold on nothing ends. */
	async endEmptyHold(tx: QueueTx, threadId: string): Promise<void> {
		if (!(await this.waits(threadId, tx))) await this.unpause(tx, threadId);
	}

	/** The failed message runs again: a failure's own hold ends, a Stop's stays. */
	async endFailedHold(tx: QueueTx, threadId: string): Promise<void> {
		await this.unpause(tx, threadId, { pausedCause: "failed_run" });
	}

	private async unpause(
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

	private async move(
		tx: QueueTx,
		id: string,
		move: MessageMove,
		opts: { threadId?: string; reason?: NotSentReason | UnsureReason } = {},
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
				// An unsure one ends when a person sends it again or dismisses it.
				endedAt: to === "taken_back" || to === "not_sent" ? now : null,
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
