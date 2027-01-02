// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSession } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";

const by = (threadId: string, sessionId: string) => ({
	threadId_sessionId: { threadId, sessionId },
});

/** What a sub-agent's own session event says of it; a part it leaves out stays as stored. */
export interface SessionReport {
	sessionId: string;
	parent?: string;
	title?: string;
	task?: string;
	state?: string;
	canCancel?: boolean;
	at: Date;
}

/** The `subagent_sessions` table: the rows the cancel endpoint checks (#1025). */
export const SubagentSessions = {
	/** One sub-agent the run's agent started, as its events last left it. */
	one: (
		threadId: string,
		sessionId: string,
	): Work.Read<SubagentSession | null> =>
		read((db) =>
			db.subagentSession.findUnique({ where: by(threadId, sessionId) }),
		),

	/** The state of each of these sub-agents that has a row. */
	states: (
		threadId: string,
		sessionIds: readonly string[],
	): Work.Read<ReadonlyMap<string, string>> =>
		read((db) =>
			db.subagentSession.findMany({
				where: { threadId, sessionId: { in: [...sessionIds] } },
				select: { sessionId: true, state: true },
			}),
		).pipe(
			Work.map((rows) => new Map(rows.map((r) => [r.sessionId, r.state]))),
		),

	/** The row of a sub-agent that sends its own session events, made or brought up to date. */
	report: (threadId: string, e: SessionReport): Work.Write<void> => {
		const ended = e.state && e.state !== "running" ? { endedAt: e.at } : {};
		return write((db) =>
			db.subagentSession.upsert({
				where: by(threadId, e.sessionId),
				create: {
					threadId,
					sessionId: e.sessionId,
					...(e.parent ? { parentSessionId: e.parent } : {}),
					title: e.title ?? "Sub-agent",
					task: e.task ?? "",
					state: e.state ?? "running",
					canCancel: e.canCancel ?? false,
					startedAt: e.at,
					...ended,
				},
				update: {
					...(e.title ? { title: e.title } : {}),
					...(e.task ? { task: e.task } : {}),
					...(e.state ? { state: e.state } : {}),
					...(e.canCancel !== undefined ? { canCancel: e.canCancel } : {}),
					...ended,
				},
			}),
		).pipe(Work.asVoid);
	},

	/** Gives a sub-agent known only by the lane its events come in a running row; one it has stays as it is. */
	open: (
		threadId: string,
		lane: {
			sessionId: string;
			parent?: string;
			title: string;
			task: string;
			startedAt: Date;
		},
	): Work.Write<void> =>
		write((db) =>
			db.subagentSession.upsert({
				where: by(threadId, lane.sessionId),
				create: {
					threadId,
					sessionId: lane.sessionId,
					...(lane.parent ? { parentSessionId: lane.parent } : {}),
					title: lane.title,
					task: lane.task,
					state: "running",
					startedAt: lane.startedAt,
				},
				update: {},
			}),
		).pipe(Work.asVoid),

	/** Ends a sub-agent that is still running; one that has ended keeps how it ended. */
	end: (
		threadId: string,
		sessionId: string,
		state: "completed" | "failed",
		at: Date,
	): Work.Write<void> =>
		write((db) =>
			db.subagentSession.updateMany({
				where: { threadId, sessionId, state: "running" },
				data: { state, endedAt: at },
			}),
		).pipe(Work.asVoid),
};
