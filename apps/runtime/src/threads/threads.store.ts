// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Schema } from "effect";
import { read, write } from "../store/query.js";
import * as Work from "../store/work.js";

/** The thread was deleted under a write to its record. */
export class ThreadGone extends Schema.TaggedError<
	ThreadGone,
	{ readonly brand: unique symbol }
>()("ThreadGone", {
	threadId: Schema.String,
}) {
	override get message() {
		return `Thread ${this.threadId} no longer exists`;
	}
}

/** The `threads` table. */
export const Threads = {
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

	/** Starts a new generation of the thread's record, so a reader holding the old one's keys reopens (#1101). */
	newRecord: (threadId: string): Work.Write<void> =>
		write((db) =>
			db.thread.updateMany({
				where: { id: threadId },
				data: { eventGeneration: { increment: 1 }, eventsLost: 0 },
			}),
		).pipe(Work.asVoid),

	/** Counts events a run could not store; the window and the stream report the record incomplete. */
	lostEvents: (threadId: string, count: number): Work.Write<void> =>
		write((db) =>
			db.thread.updateMany({
				where: { id: threadId },
				data: { eventsLost: { increment: count } },
			}),
		).pipe(Work.asVoid),
};
