// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { type OwedPush, pushOwedBy } from "../../host/push/push-outbox.js";
import { PushOutbox } from "../../host/push/push-outbox.store.js";
import * as Work from "../../store/work.js";
import { isStopEnd, stoppedByOf } from "./stopped-by.js";
import { SubagentSessions } from "./subagent-sessions.store.js";
import {
	type EventRow,
	ThreadEvents,
	type ThreadGone,
} from "./thread-events.store.js";

/** The end of a stopped turn, naming the app or thread that stopped it; any other event as it is. */
export function sign(
	event: CanonicalEvent,
	stoppedBy: string | null,
): CanonicalEvent {
	if (!isSigned(event)) return event;
	const by = stoppedByOf(stoppedBy);
	return by ? { ...event, stoppedBy: by } : event;
}

/** Whether the event is one `sign` may change: the end of a stopped turn. */
export const isSigned = (
	event: CanonicalEvent,
): event is Extract<CanonicalEvent, { kind: "error" }> =>
	event.kind === "error" && isStopEnd(event.message);

export interface Appended {
	/** The events this batch newly stored, as stored. */
	stored: CanonicalEvent[];
	/** How many the thread already held: a batch sent again stores nothing twice. */
	duplicates: number;
}

/**
 * One batch of a run's events as one transaction: the rows, the pushes they owe, the sub-agent
 * rows they change and the thread's activity stamp all commit, or none does.
 */
export const appendBatch = (
	threadId: string,
	events: readonly CanonicalEvent[],
	at: Date,
): Work.Write<Appended, ThreadGone> =>
	Work.gen(function* () {
		const stoppedBy = events.some(isSigned)
			? yield* ThreadEvents.stopper(threadId)
			: null;
		const signed = events.map((e) => sign(e, stoppedBy));
		const rows: EventRow[] = signed.map((event) => ({
			seq: event.seq,
			branchId: event.branchId,
			event: JSON.stringify(event),
		}));
		const held = new Set(yield* ThreadEvents.held(threadId, rows));
		// Before any row goes in: an insert for a thread that is gone breaks a rule nothing names.
		if (rows.some((row) => !held.has(ThreadEvents.key(row))))
			yield* ThreadEvents.touch(threadId, at);

		const stored: CanonicalEvent[] = [];
		const owed: OwedPush[] = [];
		let waiting: EventRow[] = [];
		// Rows wait to go in one statement, and go early only when a projection must read them.
		const flush = Work.gen(function* () {
			if (!waiting.length) return;
			const batch = waiting;
			waiting = [];
			yield* ThreadEvents.insert(threadId, batch, at);
		});
		const sessions = SubagentSessions.projection(threadId);
		for (const [i, event] of signed.entries()) {
			const row = rows[i] as EventRow;
			// The same key twice in one batch stores once, as it does across batches.
			if (!held.has(ThreadEvents.key(row))) {
				held.add(ThreadEvents.key(row));
				waiting.push(row);
				stored.push(event);
				const push = pushOwedBy(threadId, event);
				if (push) owed.push(push);
			}
			// Also for an event already held: a batch is sent again when its projection failed (#1176).
			yield* sessions.record(event, flush);
		}
		yield* flush;
		if (owed.length) yield* PushOutbox.owe(owed);
		return { stored, duplicates: events.length - stored.length };
	});
