// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadEvent } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";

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

/** The `thread_events` table: a thread's durable record. */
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
	 * `unique`: ask `held` first. The thread must be there: `Threads.touch` says whether it is.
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
		).pipe(Work.asVoid),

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
		seq: number,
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

	/** The first visible step whose text names `toolCallId`: where a delegate call was made, if that step is stored. */
	stepNaming: (
		threadId: string,
		toolCallId: string,
	): Work.Read<{ event: string } | null> =>
		read((db) =>
			db.threadEvent.findFirst({
				where: {
					foldedBy: null,
					threadId,
					event: { contains: JSON.stringify(toolCallId) },
					AND: { event: { contains: '"kind":"agent_step"' } },
				},
				orderBy: { seq: "asc" },
				select: { event: true },
			}),
		),

	/** Whether the thread holds an event a sub-agent sent about its own session. */
	hasSession: (threadId: string, sessionId: string): Work.Read<boolean> =>
		read((db) =>
			db.threadEvent.findFirst({
				where: {
					foldedBy: null,
					threadId,
					event: { contains: `"sessionId":${JSON.stringify(sessionId)}` },
					AND: { event: { contains: '"kind":"subagent"' } },
				},
				select: { id: true },
			}),
		).pipe(Work.map((row) => row !== null)),

	/** Deletes every event of the thread, and says how many there were. */
	clear: (threadId: string): Work.Write<number> =>
		write((db) => db.threadEvent.deleteMany({ where: { threadId } })).pipe(
			Work.map(({ count }) => count),
		),
};
