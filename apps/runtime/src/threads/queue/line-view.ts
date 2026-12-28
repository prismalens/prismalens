// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type HandedMessage,
	handedOverLine,
	isWorkflowLive,
	LINE_PAGE,
	type LineMessage,
	type MessageAction,
	type MessageOrigin,
	type MessageOriginKind,
	messageActions,
	type ThreadLine,
	UNSURE_REASONS,
	type UnsureReason,
	WAITING_REASONS,
	type WaitingReason,
} from "@prismalens/wire";
import type { QueueItem } from "../../store/index.js";
import { extrasOf, midTurnFit, originOf, type TurnTakes } from "./run-queue.js";
import {
	cutInByAgent,
	EDITABLE,
	KEPT_ASK,
	type ThreadQueue,
} from "./thread-queue.js";

/** A person edits what someone wrote; any waiting message is theirs to take back or send now. */
const canOf = (item: QueueItem, held: boolean): MessageAction[] => [
	...(EDITABLE.includes(item.senderKind as MessageOriginKind)
		? (["edit"] as const)
		: []),
	"take_back",
	...(item.editId === null &&
	(item.nowOrder === null || cutInByAgent(item) || (held && !item.passesHold))
		? (["send_now"] as const)
		: []),
];

/** What a message holds beside its words. */
const carriedBy = (item: QueueItem) => {
	const { attachments, quotes, references } = extrasOf(item);
	return {
		attachments: attachments ?? [],
		quotes: quotes ?? [],
		references: references ?? [],
	};
};

/** What the agent has and hasn't said it read, for the thread's screen: nothing at all when there is none. */
export async function handedView(
	queue: ThreadQueue,
	threadId: string,
): Promise<Pick<ThreadLine, "handed">> {
	const items = await queue.handed(threadId);
	if (!items.length) return {};
	return {
		handed: items.map((item) => ({
			messageId: item.id,
			text: item.text,
			label: item.label,
			origin: originOf(item),
			at: item.createdAt.toISOString(),
			handedAt: item.handedAt.toISOString(),
			...carriedBy(item),
			why: { code: "handed_over", text: handedOverLine("none") },
		})),
	};
}

/** What the agent may not have read, for the thread's screen: nothing at all when there is none. */
export async function unsureView(
	queue: ThreadQueue,
	threadId: string,
	agent: string,
): Promise<Pick<ThreadLine, "unsure">> {
	const items = await queue.unsure(threadId);
	if (!items.length) return {};
	return {
		unsure: items.map((item) => ({
			...unreadView(item, agent),
			can: messageActions({
				state: "unsure",
				how: item.how as LineMessage["how"],
				wentOn: false,
				kept: item.reason === "kept",
			}),
		})),
	};
}

/** One message the agent may not have read, and why nobody can tell. */
export function unreadView(
	item: QueueItem & { handedAt: Date },
	agent: string,
): HandedMessage {
	const { stoppedBy } = extrasOf(item);
	const code = (item.reason ?? "no_sign") as UnsureReason;
	return {
		messageId: item.id,
		text: item.text,
		label: item.label,
		origin: originOf(item),
		at: item.createdAt.toISOString(),
		handedAt: item.handedAt.toISOString(),
		...carriedBy(item),
		why: {
			code,
			text: UNSURE_REASONS[code]({
				agent,
				reader: "person",
				...(stoppedBy ? { stoppedBy } : {}),
			}),
		},
	};
}

/** A thread's line as its screen shows it. */
export async function lineView(
	queue: ThreadQueue,
	thread: { id: string; status: string; agent: string },
	providerStopped: boolean,
	/** What the turn that runs takes. */
	takes: TurnTakes = null,
	/** The last message of the page before; one that has left the line starts it over. */
	after?: string,
): Promise<ThreadLine> {
	const [pause, line] = await Promise.all([
		queue.pauseOf(thread.id),
		queue.inTurn(thread.id),
	]);
	const items = line.filter((i) => i.kind !== KEPT_ASK);
	const live = isWorkflowLive(thread.status);
	const from = after ? items.findIndex((i) => i.id === after) + 1 : 0;
	const page = items.slice(from, from + LINE_PAGE);
	const why = (item: QueueItem, ahead: number): WaitingReason => {
		if (pause && !item.passesHold) return "paused";
		if (item.reason && item.reason in WAITING_REASONS)
			return item.reason as WaitingReason;
		if (providerStopped) return "usage_limit";
		if (ahead) return "behind";
		if (takes)
			return item.nowOrder !== null && midTurnFit(item, takes) === "joins"
				? "next_step"
				: "after_turn";
		return live ? "no_steer" : "preparing";
	};
	return {
		paused: pause
			? {
					by: pause.by,
					cause: pause.cause,
					since: pause.since.toISOString(),
				}
			: null,
		...(takes ? { takesNow: true as const } : {}),
		...(takes?.images ? { takesPictures: true as const } : {}),
		messages: page.map((item, at): LineMessage => {
			const ahead = from + at;
			const code = why(item, ahead);
			return {
				messageId: item.id,
				text: item.text,
				label: item.label,
				origin: originOf(item),
				at: item.createdAt.toISOString(),
				how: item.how as LineMessage["how"],
				nowBy: item.nowBy ? (JSON.parse(item.nowBy) as MessageOrigin) : null,
				...carriedBy(item),
				editId: item.editId,
				editedAt: item.editedAt?.toISOString() ?? null,
				why: {
					code,
					text: WAITING_REASONS[code].words({
						agent: thread.agent,
						reader: "person",
						ahead,
						...(item.senderName ? { sender: item.senderName } : {}),
					}),
				},
				can: canOf(item, !!pause),
				...(takes ? { now: midTurnFit(item, takes) } : {}),
			};
		}),
		...(from + LINE_PAGE < items.length ? { after: page.at(-1)?.id } : {}),
	};
}
