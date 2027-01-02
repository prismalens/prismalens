// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { pushOwedBy } from "../../host/push/push-outbox.js";
import { PushOutbox } from "../../host/push/push-outbox.store.js";
import * as Work from "../../store/work.js";
import { MessageCitations } from "../references/message-citations.store.js";
import { type ThreadGone, Threads } from "../threads.store.js";
import { isStopEnd, stoppedByOf } from "./stopped-by.js";
import { type SubagentFacts, subagentRows } from "./subagent-rows.js";
import { type EventRow, ThreadEvents } from "./thread-events.store.js";
import { TurnInputs } from "./turn-inputs.store.js";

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

const rowOf = (event: CanonicalEvent): EventRow => ({
	seq: event.seq,
	branchId: event.branchId,
	event: JSON.stringify(event),
});

/**
 * One batch of a run's events as one transaction: the rows, the pushes they owe, the sub-agent
 * rows they change and the thread's activity stamp all commit, or none does. `subagents` is what
 * `subagentFacts` read for this batch; without it the sub-agent rows are left as they are.
 */
export const appendBatch = (
	threadId: string,
	events: readonly CanonicalEvent[],
	at: Date,
	subagents?: SubagentFacts,
): Work.Write<Appended, ThreadGone> => {
	// Written here, before any transaction is open. Only a stopped turn's end waits: it is signed inside.
	const written = events.map((e) => (isSigned(e) ? undefined : rowOf(e)));
	return Work.gen(function* () {
		const stoppedBy = written.includes(undefined)
			? yield* Threads.stopper(threadId)
			: null;
		const signed = events.map((e, i) => (written[i] ? e : sign(e, stoppedBy)));
		const rows = signed.map((e, i) => written[i] ?? rowOf(e));
		const held = new Set(yield* ThreadEvents.held(threadId, rows));
		const fresh = new Set<number>();
		for (const [i, row] of rows.entries()) {
			// The same key twice in one batch stores once, as it does across batches.
			if (held.has(ThreadEvents.key(row))) continue;
			held.add(ThreadEvents.key(row));
			fresh.add(i);
		}
		if (!fresh.size) return { stored: [], duplicates: events.length };
		// Before any row goes in: an insert for a thread that is gone breaks a rule nothing names.
		yield* Threads.touch(threadId, at);
		yield* ThreadEvents.insert(
			threadId,
			rows.filter((_, i) => fresh.has(i)),
			at,
		);
		if (subagents) yield* subagentRows(threadId, signed, fresh, subagents);
		const stored = signed.filter((_, i) => fresh.has(i));
		const owed = stored.flatMap((e) => pushOwedBy(threadId, e) ?? []);
		if (owed.length) yield* PushOutbox.owe(owed);
		return { stored, duplicates: events.length - stored.length };
	});
};

/**
 * Empties a thread's record for a rerun and starts a new generation of it, so a reader holding
 * the old attempt's keys reopens (#1101). What the old messages cited goes with them (#1195).
 * Says how many events there were.
 */
export const clearRecord = (threadId: string): Work.Write<number> =>
	Work.gen(function* () {
		const count = yield* ThreadEvents.clear(threadId);
		yield* TurnInputs.clear(threadId);
		yield* MessageCitations.clearFrom(threadId);
		yield* Threads.newRecord(threadId);
		return count;
	});
