// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { Effect } from "effect";
import type { SubagentSession } from "../../store/index.js";
import { read, write } from "../../store/query.js";
import * as Work from "../../store/work.js";

type SubagentEvent = Extract<CanonicalEvent, { kind: "subagent" }>;
type LaneEvent = Extract<
	CanonicalEvent,
	{ kind: "agent_step" | "tool_result" }
>;
type ResultEvent = Extract<CanonicalEvent, { kind: "tool_result" }>;

/** Heads whose row is committed, per run, so repeat lane events never query (#1176 D16). */
const seenHeads = new Map<string, Set<string>>();
const SEEN_RUNS_MAX = 200;

function remember(threadId: string, head: string): void {
	let seen = seenHeads.get(threadId);
	if (!seen) {
		if (seenHeads.size >= SEEN_RUNS_MAX) seenHeads.clear();
		seen = new Set();
		seenHeads.set(threadId, seen);
	}
	seen.add(head);
}

function stringArg(args: Record<string, unknown>, key: string): string | null {
	const v = args[key];
	return typeof v === "string" && v.trim() ? v.trim() : null;
}

const by = (threadId: string, sessionId: string) => ({
	threadId_sessionId: { threadId, sessionId },
});

/** The row of a sub-agent that sends its own session events, made or brought up to date. */
const fromSession = (threadId: string, e: SubagentEvent): Work.Write<void> => {
	const ended =
		e.state && e.state !== "running" ? { endedAt: new Date(e.ts) } : {};
	// The event sits in the lane that started it: a nested child names its parent last.
	const parent = e.path.at(-1);
	return write((db) =>
		db.subagentSession.upsert({
			where: by(threadId, e.sessionId),
			create: {
				threadId,
				sessionId: e.sessionId,
				...(parent ? { parentSessionId: parent } : {}),
				title: e.title ?? "Sub-agent",
				task: e.task ?? "",
				state: e.state ?? "running",
				canCancel: e.canCancel ?? false,
				startedAt: new Date(e.ts),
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
	).pipe(Work.map(() => undefined));
};

/** The step that made the delegate call `head` names, if it is stored. */
const delegateCall = (threadId: string, head: string) =>
	read((db) =>
		db.threadEvent.findFirst({
			where: {
				foldedBy: null,
				threadId,
				event: { contains: JSON.stringify(head) },
				AND: { event: { contains: '"kind":"agent_step"' } },
			},
			orderBy: { seq: "asc" },
			select: { event: true },
		}),
	).pipe(
		Work.map((row) => {
			if (!row) return null;
			try {
				const step = JSON.parse(row.event) as LaneEvent;
				if (step.kind !== "agent_step") return null;
				const c = step.toolCalls.find((t) => t.toolCallId === head);
				return c ? { name: c.name, args: c.args, at: step.ts } : null;
			} catch {
				return null;
			}
		}),
	);

/** Keeps `subagent_sessions` in step with a run's events (#1025): the rows are what the cancel endpoint checks. */
export const SubagentSessions = {
	/** One sub-agent the run's agent started, as its events last left it. */
	one: (
		threadId: string,
		sessionId: string,
	): Work.Read<SubagentSession | null> =>
		read((db) =>
			db.subagentSession.findUnique({ where: by(threadId, sessionId) }),
		),

	/**
	 * What one batch of a run's events does to its sub-agent rows. `record` takes the events in
	 * order; `stored` is run before the thread's events are read, and must leave the record
	 * holding every event up to the one given.
	 */
	projection(threadId: string) {
		/** Heads given a row by this work: committed or not, it need not ask again. */
		const opened = new Set<string>();

		/** Gives the sub-agent at `e.path[at]` its row, under the one before it. */
		const open = <E>(e: LaneEvent, at: number, stored: Work.Write<void, E>) =>
			Work.gen(function* () {
				const head = e.path[at] as string;
				const parent = e.path[at - 1];
				if (opened.has(head) || seenHeads.get(threadId)?.has(head)) return;
				const known = yield* read((db) =>
					db.subagentSession.findUnique({
						where: by(threadId, head),
						select: { id: true },
					}),
				);
				if (!known) {
					yield* stored;
					const call = yield* delegateCall(threadId, head);
					yield* write((db) =>
						db.subagentSession.upsert({
							where: by(threadId, head),
							create: {
								threadId,
								sessionId: head,
								...(parent ? { parentSessionId: parent } : {}),
								title: (
									(call &&
										(stringArg(call.args, "description") ??
											stringArg(call.args, "name"))) ??
									(at === e.path.length - 1 ? e.label : null) ??
									call?.name ??
									"Sub-agent"
								).slice(0, 200),
								task: (call && stringArg(call.args, "prompt")) ?? "",
								state: "running",
								startedAt: new Date(call?.at ?? e.ts),
							},
							update: {},
						}),
					);
				}
				opened.add(head);
				// Remembered across batches only once the row is durable: a rollback leaves it to be made again.
				yield* Work.afterCommit(Effect.sync(() => remember(threadId, head)));
			});

		/** A delegate call's own result ends that call's row, unless the sub-agent ends by its own events. */
		const settle = <E>(e: ResultEvent, stored: Work.Write<void, E>) =>
			Work.gen(function* () {
				const sessionId = e.result.toolCallId;
				const row = yield* read((db) =>
					db.subagentSession.findUnique({
						where: by(threadId, sessionId),
						select: { state: true },
					}),
				);
				if (row?.state !== "running") return;
				yield* stored;
				const own = yield* read((db) =>
					db.threadEvent.findFirst({
						where: {
							foldedBy: null,
							threadId,
							event: { contains: `"sessionId":${JSON.stringify(sessionId)}` },
							AND: { event: { contains: '"kind":"subagent"' } },
						},
						select: { id: true },
					}),
				);
				if (own) return;
				yield* write((db) =>
					db.subagentSession.updateMany({
						where: { threadId, sessionId, state: "running" },
						data: {
							state: e.result.ok ? "completed" : "failed",
							endedAt: new Date(e.ts),
						},
					}),
				);
			});

		return {
			record: <E>(
				e: CanonicalEvent,
				stored: Work.Write<void, E>,
			): Work.Write<void, E> =>
				Work.gen(function* () {
					if (e.kind === "subagent") return yield* fromSession(threadId, e);
					if (e.kind !== "agent_step" && e.kind !== "tool_result") return;
					for (let i = 0; i < e.path.length; i++) yield* open(e, i, stored);
					if (e.kind === "tool_result") yield* settle(e, stored);
				}),
		};
	},
};
