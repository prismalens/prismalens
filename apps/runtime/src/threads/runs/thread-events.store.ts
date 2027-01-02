// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Schema } from "effect";
import type { ThreadEvent } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";

/** The thread was deleted under a write to its record. */
export class ThreadGone extends Schema.TaggedError<ThreadGone>()("ThreadGone", {
	threadId: Schema.String,
}) {
	override get message() {
		return `Thread ${this.threadId} no longer exists`;
	}
}

/** An event as it is stored: its key in the thread, and the event as JSON text. */
export interface EventRow {
	seq: number;
	branchId: string;
	event: string;
}

const key = (row: { branchId: string; seq: number }) =>
	`${row.branchId}\n${row.seq}`;
/** Rows whose JSON text names one of these kinds; the text can also match a kind nested in a tool call. */
const ofKind = (kinds: readonly string[] | undefined) =>
	kinds
		? { OR: kinds.map((k) => ({ event: { contains: `"kind":"${k}"` } })) }
		: {};

/** A thread's durable record: its events, and the columns of its row that describe them. */
export const ThreadEvents = {
	/** Which of these rows the thread already holds, by `key`. */
	held: (
		threadId: string,
		rows: readonly EventRow[],
	): Work.Read<ReadonlySet<string>> =>
		read((db) =>
			db.threadEvent.findMany({
				where: { threadId, seq: { in: rows.map((r) => r.seq) } },
				select: { branchId: true, seq: true },
			}),
		).pipe(Work.map((found) => new Set(found.map(key)))),

	key,

	/**
	 * Stores the rows in one statement, all created `at`. A row the thread already holds breaks
	 * `unique`: ask `held` first. The thread must be there: `touch` says whether it is.
	 */
	insert: (
		threadId: string,
		rows: readonly EventRow[],
		at: Date,
	): Work.Write<void> =>
		write((db) =>
			db.threadEvent.createMany({
				data: rows.map(({ seq, branchId, event }) => ({
					threadId,
					seq,
					branchId,
					event,
					createdAt: at,
				})),
			}),
		).pipe(Work.map(() => undefined)),

	/**
	 * Stamps when the thread's agent last wrote, so a resume reads its idle time cheaply (#1024).
	 * Fails when the thread is gone.
	 */
	touch: (threadId: string, at: Date): Work.Write<void, ThreadGone> =>
		Work.gen(function* () {
			const { count } = yield* write((db) =>
				db.thread.updateMany({
					where: { id: threadId },
					data: { lastActivityAt: at },
				}),
			);
			if (!count) return yield* Work.fail(new ThreadGone({ threadId }));
		}),

	/** Who stopped the thread, as stored; null when nobody is named or the thread is gone. */
	stopper: (threadId: string): Work.Read<string | null> =>
		read((db) =>
			db.thread.findUnique({
				where: { id: threadId },
				select: { stoppedBy: true },
			}),
		).pipe(Work.map((row) => row?.stoppedBy ?? null)),

	/** The highest stored `seq`, -1 when the thread has no event. */
	lastSeq: (threadId: string): Work.Read<number> =>
		read((db) =>
			db.threadEvent.aggregate({ where: { threadId }, _max: { seq: true } }),
		).pipe(Work.map(({ _max }) => _max.seq ?? -1)),

	/** Up to `take` visible rows after `cursor`, in order. */
	page: (
		threadId: string,
		options: { after?: number; take: number; kinds?: readonly string[] },
	): Work.Read<ThreadEvent[]> =>
		read((db) =>
			db.threadEvent.findMany({
				where: {
					foldedBy: null,
					threadId,
					...ofKind(options.kinds),
					...(options.after !== undefined
						? { seq: { gt: options.after } }
						: {}),
				},
				orderBy: [{ seq: "asc" }, { branchId: "asc" }],
				take: options.take,
			}),
		),

	/** Every visible row at one `seq`: the branches that fanned out there. */
	at: (
		threadId: string,
		seq: number | undefined,
		kinds?: readonly string[],
	): Work.Read<ThreadEvent[]> =>
		read((db) =>
			db.threadEvent.findMany({
				where: { foldedBy: null, threadId, seq, ...ofKind(kinds) },
				orderBy: [{ branchId: "asc" }],
			}),
		),

	/** The visible rows whose text names `sessionId`, in order; `also` narrows them to rows matching any of it. */
	naming: (
		threadId: string,
		sessionId: string,
		also?: readonly string[],
	): Work.Read<{ event: string }[]> =>
		read((db) =>
			db.threadEvent.findMany({
				where: {
					foldedBy: null,
					threadId,
					event: { contains: JSON.stringify(sessionId) },
					...(also
						? { OR: also.map((part) => ({ event: { contains: part } })) }
						: {}),
				},
				orderBy: { seq: "asc" },
				select: { event: true },
			}),
		),

	/**
	 * Empties the record for a rerun and starts a new generation, so a reader holding the old
	 * attempt's keys reopens (#1101). Citations go too: a kept one would name what the rerun writes there (#1195).
	 */
	clear: (threadId: string): Work.Write<number> =>
		Work.gen(function* () {
			const { count } = yield* write((db) =>
				db.threadEvent.deleteMany({ where: { threadId } }),
			);
			yield* write((db) => db.turnInput.deleteMany({ where: { threadId } }));
			yield* write((db) =>
				db.messageCitation.deleteMany({ where: { sourceThreadId: threadId } }),
			);
			yield* write((db) =>
				db.thread.updateMany({
					where: { id: threadId },
					data: { eventGeneration: { increment: 1 }, eventsLost: 0 },
				}),
			);
			return count;
		}),

	/** Counts events a run could not store; the window and the stream report the record incomplete. */
	lost: (threadId: string, count: number): Work.Write<void> =>
		write((db) =>
			db.thread.updateMany({
				where: { id: threadId },
				data: { eventsLost: { increment: count } },
			}),
		).pipe(Work.map(() => undefined)),
};
