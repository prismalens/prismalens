// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	AttentionEvent,
	AttentionKind,
	ThreadStatus,
} from "@prismalens/contracts";

/** The mark an event draws: the status it moved the thread to. */
export function kindStatus(
	kind: AttentionKind,
	now: ThreadStatus | null,
): ThreadStatus {
	switch (kind) {
		case "needs_you":
			return now === "question" ? "question" : "approval";
		case "limited":
			return "limited";
		case "blocked":
			return "blocked";
		case "failed":
			return "failed";
		case "finished":
			return now === "stopped" ? "stopped" : "done";
		case "started":
			return "working";
		case "note":
			return now ?? "working";
	}
}

/**
 * The one event a thread reads as: the one that matches where the thread is now, so a run
 * that failed and then finished reads Done, never Failed. Else a stop, the finish, the start.
 */
export function currentEvent(
	events: AttentionEvent[],
	now: ThreadStatus | null,
): AttentionEvent | undefined {
	const urgent = (e: AttentionEvent) =>
		e.kind === "needs_you" ||
		e.kind === "failed" ||
		e.kind === "blocked" ||
		e.kind === "limited";
	const match = events.find(
		(e) => e.kind !== "note" && kindStatus(e.kind, e.status ?? now) === now,
	);
	// A note outranks an ending or a start, never something waiting on the person.
	return (
		(match && urgent(match) ? match : undefined) ??
		events.find((e) => e.kind === "note") ??
		match ??
		events.find(urgent) ??
		events.find((e) => e.kind === "finished") ??
		events.find((e) => e.kind === "started") ??
		events[0]
	);
}

/** Threads with an unread event: the one count the tab, the sidebar and the list agree on. */
export function unreadThreadCount(events: AttentionEvent[]): number {
	return new Set(events.filter((e) => !e.readAt).map((e) => e.threadId)).size;
}
