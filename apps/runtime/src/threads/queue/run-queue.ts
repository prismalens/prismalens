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
	type LineListener,
	type QueuePort,
	type SteerLine,
} from "../../agents/engine/index.js";
import type { QueueItem } from "../../store/index.js";
import { isShutdown } from "../dispatch/run-abort.js";
import { attachmentsDir } from "../runs/attachments.service.js";
import { LIMIT_CUT, type ThreadQueue } from "./thread-queue.js";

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

/**
 * Whether it may reach an agent inside a turn another message started. A slash command runs only as a
 * prompt of its own, and what was sent now stops the turn.
 */
export const joinsTurn = (item: QueueItem): boolean =>
	item.nowOrder === null &&
	!extrasOf(item).waitForRun &&
	!commandOf({ text: item.text, origin: originOf(item) });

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
		signal: AbortSignal;
		/** A cut message this run sends again; `opens` when the run asks the queue for it. */
		again?: { id: string; opens: boolean };
		compose?: ComposeContext;
		/** What a later message of the run also tells its agent; the first one's went with the run. */
		notes?: (item: QueueItem) => Promise<PromptNote[]>;
		/** The turn that starts, whoever's message it carries, and null once it ended. */
		onTurn?: (turnId: number | null) => void;
		onInterrupt: QueuePort["onInterrupt"];
		/** What waits has changed. */
		onLine?: (listener: LineListener) => () => void;
	},
): QueuePort {
	const { threadId, jobId, again } = run;
	let turnSeq: number | null = null;
	let opens = !!again?.opens;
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
				if (cut?.state === "handed_over") return lineOf(cut, run.compose);
			}
			const item = await queue.claim(threadId, {
				jobId,
				// Before the first turn nothing runs, so a "next pause" item never opens the run.
				running: turnSeq !== null,
			});
			if (!item) return null;
			try {
				return await withNotes(item);
			} catch (e) {
				await queue.back(item.id);
				throw e;
			}
		},
		async started(ids, turnId) {
			const last = ids.at(-1);
			if (turnSeq !== null && last)
				await queue.goesOnWith(last, { threadId, jobId });
			turnSeq = turnId;
			if (noted && ids.includes(noted.id))
				for (const note of noted.notes) note.told?.();
			noted = null;
			if (again && ids.includes(again.id))
				await queue.handAgain(again.id, { jobId, turnSeq: turnId });
			await queue.atTurn(ids, { jobId, turnSeq: turnId });
			// Last: the engine takes a stop for this turn only once this returns.
			run.onTurn?.(turnId);
		},
		async ended(ids, end) {
			run.onTurn?.(null);
			// PrismaLens is closing: the next start finds the attempt open and decides.
			if (isShutdown(run.signal)) return;
			if (!end.sent) {
				// The agent may have read it in the turn that was cut, so it stays cut.
				for (const id of ids) if (id !== again?.id) await queue.back(id);
				return;
			}
			if (turnSeq === null) return;
			await queue.ended(
				{ jobId, turnSeq },
				resumesLater(end.failure) ? LIMIT_CUT : end.outcome,
			);
		},
		onInterrupt: run.onInterrupt,
		...(run.onLine
			? {
					midTurn: {
						async claim() {
							const item = await queue.claimMidTurn(
								threadId,
								{ jobId },
								joinsTurn,
							);
							if (!item) return null;
							try {
								return await lineOf(item, run.compose);
							} catch (e) {
								await queue.back(item.id);
								throw e;
							}
						},
						giving: (id: string, turnId: number) =>
							queue.atTurn([id], { jobId, turnSeq: turnId }),
						took: (id: string) => queue.took(id),
						read: (id: string) => queue.read(id),
						async back(id: string) {
							await queue.back(id);
						},
						listen: run.onLine,
					},
				}
			: {}),
	};
}
