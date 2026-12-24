// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Thread-wide state for a windowed thread (#1101 cat 12): the server's materialized
 * open asks and queue, with only the events received since open laid
 * over them. Never replayed from a window, which holds a slice of the record.
 */
import {
	type CanonicalEvent,
	type PendingAsk,
	pendingAsks,
	type ThreadState,
} from "@prismalens/contracts";

/** Whether an event ends its ask, for good: an ask id never opens twice. */
export function closesAsk(
	e: CanonicalEvent,
): e is Extract<CanonicalEvent, { kind: "ask_closed" | "permission_answer" }> {
	return e.kind === "ask_closed" || e.kind === "permission_answer";
}

/** Whether an event opens or ends an ask: there are few, and which asks wait rests on every one. */
export const isAskEvent = (e: CanonicalEvent): boolean =>
	e.kind === "ask_opened" || e.kind === "permission_ask" || closesAsk(e);

/**
 * Open asks: the server's and those the delta opened, less any it closed, in whatever
 * order they came: a new stream replays an ask after its answer is already here.
 */
export function overlayAsks(
	threadId: string,
	base: readonly PendingAsk[],
	delta: readonly CanonicalEvent[],
): PendingAsk[] {
	const closed = new Set<string>();
	for (const e of delta) if (closesAsk(e)) closed.add(e.askId);
	const opened = pendingAsks(threadId, delta);
	const out = base.filter((a) => !closed.has(a.askId));
	for (const a of opened)
		if (!closed.has(a.askId) && !out.some((b) => b.askId === a.askId))
			out.push(a);
	return out;
}

/** The queue as `message_queued` events, so `queuedMessages` reads it beside the delta. */
export function queueEvents(
	threadId: string,
	queue: ThreadState["queue"],
): CanonicalEvent[] {
	return queue.map((q) => ({
		kind: "message_queued" as const,
		runId: threadId,
		branchId: "queue",
		path: [],
		seq: -1,
		ts: q.at,
		messageId: q.messageId,
		text: q.text,
		...(q.origin ? { origin: q.origin } : {}),
		...(q.parts ? { parts: q.parts } : {}),
	}));
}
