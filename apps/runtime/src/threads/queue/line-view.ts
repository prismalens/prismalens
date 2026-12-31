// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isWorkflowLive,
	LINE_PAGE,
	type LineMessage,
	type MessageAction,
	type MessageOrigin,
	type MessageOriginKind,
	type ThreadLine,
	WAITING_REASONS,
	type WaitingReason,
} from "@prismalens/wire";
import type { QueueItem } from "../../store/index.js";
import { extrasOf, originOf } from "./run-queue.js";
import { cutInByAgent, EDITABLE, type ThreadQueue } from "./thread-queue.js";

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

/** A thread's line as its screen shows it. */
export async function lineView(
	queue: ThreadQueue,
	thread: { id: string; status: string; agent: string },
	providerStopped: boolean,
	/** The last message of the page before; one that has left the line starts it over. */
	after?: string,
): Promise<ThreadLine> {
	const [pause, items] = await Promise.all([
		queue.pauseOf(thread.id),
		queue.inTurn(thread.id),
	]);
	const live = isWorkflowLive(thread.status);
	const from = after ? items.findIndex((i) => i.id === after) + 1 : 0;
	const page = items.slice(from, from + LINE_PAGE);
	const why = (item: QueueItem, ahead: number): WaitingReason => {
		if (pause && !item.passesHold) return "paused";
		if (item.reason && item.reason in WAITING_REASONS)
			return item.reason as WaitingReason;
		if (providerStopped) return "usage_limit";
		if (ahead) return "behind";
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
		messages: page.map((item, at): LineMessage => {
			const ahead = from + at;
			const extras = extrasOf(item);
			const code = why(item, ahead);
			return {
				messageId: item.id,
				text: item.text,
				label: item.label,
				origin: originOf(item),
				at: item.createdAt.toISOString(),
				how: item.how as LineMessage["how"],
				nowBy: item.nowBy ? (JSON.parse(item.nowBy) as MessageOrigin) : null,
				attachments: extras.attachments ?? [],
				quotes: extras.quotes ?? [],
				references: extras.references ?? [],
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
			};
		}),
		...(from + LINE_PAGE < items.length ? { after: page.at(-1)?.id } : {}),
	};
}
