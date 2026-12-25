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
} from "@prismalens/contracts";
import type { QueueItem } from "@prismalens/database";
import type { QueuePort, SteerLine } from "@prismalens/engine";
import { attachmentsDir } from "../../modules/investigations/attachments.service.js";
import { isShutdown } from "../dispatch/run-abort.js";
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

export const originOf = (
	item: Pick<QueueItem, "senderKind" | "senderId" | "senderName" | "extras">,
): MessageOrigin => {
	const { senderLink } = extrasOf(item);
	return {
		kind: item.senderKind as MessageOriginKind,
		...(item.senderId ? { id: item.senderId } : {}),
		...(item.senderName ? { name: item.senderName } : {}),
		...(senderLink ? { link: senderLink } : {}),
	};
};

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
				? await compose?.(asked, item.investigationId)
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
		/** The turn that starts, whoever's message it carries. */
		onTurn?: (turnId: number) => void;
		onInterrupt: QueuePort["onInterrupt"];
	},
): QueuePort {
	const { threadId, jobId, again } = run;
	let turnSeq: number | null = null;
	let shown: Promise<void> = Promise.resolve();
	let opens = !!again?.opens;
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
			});
			if (!item) return null;
			try {
				return await lineOf(item, run.compose);
			} catch (e) {
				await queue.back(item.id);
				throw e;
			}
		},
		async started(ids, turnId) {
			turnSeq = turnId;
			run.onTurn?.(turnId);
			if (again && ids.includes(again.id))
				await queue.handAgain(again.id, { jobId, turnSeq: turnId });
			await queue.atTurn(ids, { jobId, turnSeq: turnId });
		},
		wentOn(ids) {
			if (turnSeq === null) return;
			// A sign that isn't stored reads as doubt, never as proof.
			shown = queue.wentOn(ids, { jobId, turnSeq }).catch(() => {});
		},
		async ended(ids, end) {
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
			);
		},
		onInterrupt: run.onInterrupt,
	};
}
