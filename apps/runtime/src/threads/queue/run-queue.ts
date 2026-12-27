// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { join } from "node:path";
import {
	isBlockedMode,
	isRetryMode,
	type JobAttachment,
	type JobMessageContext,
	type MessageOrigin,
	type MessageOriginKind,
	type MessagePart,
	type RunChoice,
	type RunFailure,
} from "@prismalens/wire";
import {
	commandOf,
	type QueuePort,
	type SteerLine,
	sentAsImage,
} from "../../agents/engine/index.js";
import type { QueueItem } from "../../store/index.js";
import { isShutdown } from "../dispatch/run-abort.js";
import { attachmentsDir } from "../runs/attachments.service.js";
import { KEPT_ASK, LIMIT_CUT, type ThreadQueue } from "./thread-queue.js";

/** What goes with an item's text, as `extras` stores it. */
export interface ItemExtras {
	attachments?: Omit<JobAttachment, "path">[] | null;
	quotes?: JobMessageContext["quotes"] | null;
	references?: JobMessageContext["references"] | null;
	/** The text the quotes and references added when it was sent. */
	addendum?: string | null;
	/** Several senders' texts, joined into `text`. */
	parts?: MessagePart[];
	/** The agent reads the text as it is, with no line on who sent it. */
	asSent?: true;
	waitForRun?: true;
	/** The sender's link, which the agent reads beside its name. */
	senderLink?: string;
	/** What the person chose for the run this message opens. */
	opens?: ItemOpening;
	/** Who stopped the turn it may not have been read in, when it wasn't the person. */
	stoppedBy?: string;
}

/** A choice of agent, model or context, used when the message finds the thread idle. */
export interface ItemOpening {
	to?: RunChoice;
	fresh?: boolean;
	compact?: { command: string; instructions?: string };
}

export type ComposeContext = (
	input: Pick<JobMessageContext, "quotes" | "references">,
	threadId: string,
) => Promise<JobMessageContext | undefined>;

export const extrasOf = (item: Pick<QueueItem, "extras">): ItemExtras =>
	item.extras ? (JSON.parse(item.extras) as ItemExtras) : {};

export function originOf(
	item: Pick<QueueItem, "senderKind" | "senderId" | "senderName" | "extras">,
): MessageOrigin {
	const { senderLink } = extrasOf(item);
	return {
		kind: item.senderKind as MessageOriginKind,
		...(item.senderId ? { id: item.senderId } : {}),
		...(item.senderName ? { name: item.senderName } : {}),
		...(senderLink ? { link: senderLink } : {}),
	};
}

/** An item as the engine sends it. One from before the queue has its quotes' text composed now. */
export async function lineOf(
	item: QueueItem,
	compose?: ComposeContext,
): Promise<SteerLine> {
	const { attachments, quotes, references, addendum, parts, asSent } =
		extrasOf(item);
	const asked = {
		...(quotes?.length ? { quotes } : {}),
		...(references?.length ? { references } : {}),
	};
	const context =
		typeof addendum === "string"
			? { ...asked, addendum }
			: quotes?.length || references?.length
				? await compose?.(asked, item.threadId)
				: undefined;
	return {
		id: item.id,
		text: item.text,
		origin: originOf(item),
		...(item.kind === KEPT_ASK ? { hidden: true } : {}),
		...(parts?.length ? { parts } : {}),
		...(asSent ? { asSent } : {}),
		...(attachments?.length
			? {
					attachments: attachments.map((a) => ({
						...a,
						path: join(attachmentsDir(), a.id),
					})),
				}
			: {}),
		...(context ? { context } : {}),
		waited: {
			since: item.createdAt.toISOString(),
			...(item.editedAt ? { edited: item.editedAt.toISOString() } : {}),
		},
		...(item.how === "interrupt" ? { now: true } : {}),
		...(item.nowBy ? { nowBy: JSON.parse(item.nowBy) as MessageOrigin } : {}),
	};
}

/** What the turn under way takes from a message while it works; null when it takes none. */
export type TurnTakes = { images: boolean } | null;

/**
 * What a Send now of this item does to a turn that takes messages: it goes in, waits for the turn's
 * end (a command can't run inside one), or stops the turn (its agent takes no pictures).
 */
export function midTurnFit(
	item: Pick<
		QueueItem,
		"text" | "extras" | "senderKind" | "senderId" | "senderName" | "nowBy"
	>,
	takes: { images: boolean },
): "joins" | "waits" | "stops" {
	const { attachments, opens, asSent } = extrasOf(item);
	const by = item.nowBy ? (JSON.parse(item.nowBy) as MessageOrigin) : null;
	// An app's own Send now never enters a turn; a person may send its message now.
	if (by?.kind === "app") return "waits";
	if (
		opens ||
		(!asSent && commandOf({ text: item.text, origin: originOf(item) }))
	)
		return "waits";
	return !takes.images && attachments?.some(sentAsImage) ? "stops" : "joins";
}

/** The provider stops a limit wake resumes: only their message goes again by itself. */
const resumesLater = (failure: RunFailure | undefined): boolean =>
	!!failure &&
	(failure.mode === "usage_limit" ||
		isRetryMode(failure.mode) ||
		isBlockedMode(failure.mode));

/** What PrismaLens adds to a prompt; `told` hears that it went with one. */
export interface PromptNote {
	text: string;
	told?: () => void;
}

/** The thread's queue as one job's run uses it. */
export function runQueue(
	queue: ThreadQueue,
	run: {
		threadId: string;
		jobId: string;
		/** The job claim of this run; without it nothing says what the run is at. */
		claim?: string;
		signal: AbortSignal;
		/** A cut message this run sends again; `opens` when the run asks the queue for it. */
		again?: { id: string; opens: boolean };
		compose?: ComposeContext;
		/** What a later message of the run also tells its agent; the first one's went with the run. */
		notes?: (item: QueueItem) => Promise<PromptNote[]>;
		/** The turn that starts, whoever's message it carries, and null once it ended. */
		onTurn?: (turnId: number | null) => void;
		onInterrupt: QueuePort["onInterrupt"];
		/** What the turn under way takes, as it changes. */
		onTakes?: (takes: TurnTakes) => void;
		/** Told on each change of the thread's line; absent, no message enters a running turn. */
		onLine?: (changed: () => void) => () => void;
	},
): QueuePort {
	const { threadId, jobId, again } = run;
	let turnSeq: number | null = null;
	let shown: Promise<void> = Promise.resolve();
	let opens = !!again?.opens;
	/** The queue's message the run is at; claiming it said so. */
	let taken: string | null = null;
	/** Whether a message could start a turn, as last read. */
	let waiting = false;
	let takes: { images: boolean } = { images: false };
	const midTurn = (
		onLine: NonNullable<typeof run.onLine>,
	): NonNullable<QueuePort["midTurn"]> => ({
		onAsked(asked, { images }) {
			takes = { images };
			const look = async () => {
				waiting = await queue.wouldGo(threadId);
				asked();
			};
			const changed = () => {
				// Unread, the message still waits, and goes when the turn ends.
				look().catch(() => {});
			};
			const off = onLine(changed);
			run.onTakes?.(takes);
			changed();
			return () => {
				off();
				run.onTakes?.(null);
			};
		},
		waits: () => waiting,
		ownTurn(turnId) {
			run.onTurn?.(turnId);
			run.onTakes?.(turnId === null ? takes : null);
		},
		async claim(turnId) {
			const item = await queue.claim(threadId, {
				jobId,
				turnSeq: turnId,
				running: true,
				canProveRead: true,
				...(run.claim ? { claim: run.claim } : {}),
				only: (i) => i.nowOrder !== null && midTurnFit(i, takes) === "joins",
			});
			if (!item) return null;
			try {
				return await lineOf(item, run.compose);
			} catch (e) {
				await queue.back(item.id);
				throw e;
			}
		},
		read(id) {
			if (turnSeq === null) return;
			const at = { jobId, turnSeq };
			shown = shown.then(() => queue.proveRead(id, at)).catch(() => {});
		},
		wentOn(id) {
			if (turnSeq === null) return;
			const at = { jobId, turnSeq };
			shown = shown.then(() => queue.wentOn([id], at)).catch(() => {});
		},
		async unused(id) {
			await queue.back(id);
		},
	});
	let noted: { id: string; notes: PromptNote[] } | null = null;
	const withNotes = async (item: QueueItem): Promise<SteerLine> => {
		const line = await lineOf(item, run.compose);
		noted = null;
		const notes = (turnSeq !== null && (await run.notes?.(item))) || [];
		if (!notes.length) return line;
		noted = { id: item.id, notes };
		return {
			...line,
			context: {
				...line.context,
				addendum: [line.context?.addendum, ...notes.map((n) => n.text)]
					.filter(Boolean)
					.join("\n\n"),
			},
		};
	};
	return {
		async claim() {
			if (opens && again) {
				opens = false;
				const cut = await queue.item(again.id);
				if (
					cut?.state === "handed_over" ||
					(cut?.state === "unsure" && !cut.endedAt)
				)
					return lineOf(cut, run.compose);
			}
			const item = await queue.claim(threadId, {
				jobId,
				// Before the first turn nothing runs, so a "next pause" item never opens the run.
				running: turnSeq !== null,
				...(run.claim ? { claim: run.claim } : {}),
			});
			if (!item) {
				waiting = false;
				return null;
			}
			taken = item.id;
			try {
				return await withNotes(item);
			} catch (e) {
				await queue.back(item.id);
				throw e;
			}
		},
		async started(ids, turnId) {
			// A message sent into the run, not from the queue, is one of its own as well.
			const [said] = ids;
			if (run.claim && turnSeq !== null && said && !ids.includes(taken ?? ""))
				await queue.goesOnWith(said, { jobId, claim: run.claim });
			turnSeq = turnId;
			if (noted && ids.includes(noted.id))
				for (const note of noted.notes) note.told?.();
			noted = null;
			if (again && ids.includes(again.id))
				await queue.handAgain(again.id, { jobId, turnSeq: turnId });
			await queue.atTurn(ids, { jobId, turnSeq: turnId });
			await queue.keptGo(threadId);
			// Last: the engine takes a stop for this turn only once this returns.
			run.onTurn?.(turnId);
		},
		wentOn(ids) {
			if (turnSeq === null) return;
			const at = { jobId, turnSeq };
			// A sign that isn't stored reads as doubt, never as proof.
			shown = shown.then(() => queue.wentOn(ids, at)).catch(() => {});
		},
		async ended(ids, end) {
			run.onTurn?.(null);
			await shown;
			// PrismaLens is closing: the next start finds the attempt open and decides.
			if (isShutdown(run.signal)) return;
			if (!end.sent) {
				for (const id of ids) await queue.back(id, id === again?.id);
				return;
			}
			if (turnSeq === null) return;
			await queue.ended(
				{ jobId, turnSeq },
				resumesLater(end.failure) ? LIMIT_CUT : end.outcome,
				end.commandRan,
				end.kept,
			);
		},
		onInterrupt: (stop) =>
			run.onInterrupt((turnId) => {
				const stopped = stop(turnId);
				// The message it was stopped for is stored already.
				if (stopped) waiting = true;
				return stopped;
			}),
		...(run.onLine ? { midTurn: midTurn(run.onLine) } : {}),
	};
}
