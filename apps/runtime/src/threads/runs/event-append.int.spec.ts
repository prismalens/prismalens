// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, layer } from "@effect/vitest";
import type { CanonicalEvent } from "@prismalens/wire";
import { Effect, Schema } from "effect";
import { vi } from "vitest";
import { Database } from "../../store/database.js";
import type { PrismaClient } from "../../store/generated/client.js";
import { DatabaseClients } from "../../store/internal/clients.js";
import * as Work from "../../store/work.js";
import { appendBatch } from "./event-append.js";
import { SubagentSessions } from "./subagent-sessions.store.js";
import { ThreadEvents, ThreadGone } from "./thread-events.store.js";
import { TurnInputs } from "./turn-inputs.store.js";

// Each block migrates a database of its own first, which a loaded machine takes a while over.
const SETUP = { timeout: "120 seconds" } as const;
vi.setConfig({ testTimeout: 20_000 });

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const AT = new Date("2026-11-18T00:00:00.000Z");
const LATER = new Date("2026-11-18T00:05:00.000Z");
const ASK = "5a0c2f1e-7a56-4a59-9d7c-0f6f3f1d2b11";

const base = (seq: number, ts = AT) => ({
	runId: "11111111-1111-4111-8111-111111111111",
	branchId: "main",
	path: [] as string[],
	seq,
	label: null,
	ts: ts.toISOString(),
});
type Call = { toolCallId: string; name: string; args: Record<string, unknown> };
const step = (seq: number, over: { path?: string[]; label?: string; toolCalls?: Call[]; ts?: Date } = {}) =>
	({
		kind: "agent_step",
		...base(seq, over.ts),
		path: over.path ?? [],
		label: over.label ?? null,
		text: `step ${seq}`,
		toolCalls: over.toolCalls ?? [],
	}) as CanonicalEvent;
/** An ask nobody was there to answer: the one event here that owes a push. */
const unattended = (seq: number) =>
	({ kind: "permission_answer", ...base(seq), askId: ASK, outcome: "unattended" }) as CanonicalEvent;
const delegated = (toolCallId: string, args: Record<string, unknown>): Call => ({ toolCallId, name: "delegate", args });
const result = (seq: number, toolCallId: string, ok: boolean, ts = LATER) =>
	({
		kind: "tool_result",
		...base(seq, ts),
		result: { name: "delegate", toolCallId, source: "delegate", ok, error: ok ? null : "failed", preview: "done" },
	}) as CanonicalEvent;
const session = (seq: number, over: Partial<Extract<CanonicalEvent, { kind: "subagent" }>>, ts = AT) =>
	({
		kind: "subagent",
		phase: "started",
		...base(seq, ts),
		sessionId: "sub-1",
		...over,
	}) as CanonicalEvent;

/** The database's rows as they are, for what a test asserts was stored. */
const stored = <A>(look: (client: PrismaClient) => Promise<A>) =>
	Effect.flatMap(DatabaseClients, ({ client }) => Effect.promise(() => look(client)));
const thread = stored((client) => client.thread.create({ data: { status: "running", harness: "opencode" } })).pipe(
	Effect.map((row) => row.id),
);
const eventsOf = (threadId: string) =>
	stored((client) =>
		client.threadEvent.findMany({
			where: { threadId },
			orderBy: { seq: "asc" },
			select: { seq: true, branchId: true, event: true, createdAt: true },
		}),
	);
const pushesOf = (threadId: string) =>
	stored((client) => client.pushOutbox.findMany({ where: { threadId }, select: { kind: true, askId: true } }));
const sessionsOf = (threadId: string) =>
	stored((client) =>
		client.subagentSession.findMany({
			where: { threadId },
			orderBy: { sessionId: "asc" },
			select: { sessionId: true, parentSessionId: true, title: true, task: true, state: true, startedAt: true, endedAt: true },
		}),
	);
const activityOf = (threadId: string) =>
	stored((client) => client.thread.findUniqueOrThrow({ where: { id: threadId } })).pipe(
		Effect.map((row) => row.lastActivityAt),
	);

layer(Database.layerTest, SETUP)("appendBatch", (it) => {
	it.effect("stores a batch's events as JSON created at the time given, stamps the thread's activity and owes the push an event calls for", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			const events = [step(1), unattended(2)];

			const appended = yield* db.transaction(appendBatch(id, events, AT));

			expect(appended).toEqual({ stored: events, duplicates: 0 });
			expect(yield* eventsOf(id)).toEqual([
				{ seq: 1, branchId: "main", event: JSON.stringify(events[0]), createdAt: AT },
				{ seq: 2, branchId: "main", event: JSON.stringify(events[1]), createdAt: AT },
			]);
			expect(yield* activityOf(id)).toEqual(AT);
			expect(yield* pushesOf(id)).toEqual([{ kind: "ask_refused", askId: ASK }]);
		}),
	);

	it.effect("stores only the events the thread does not hold, counts the rest as duplicates, and leaves the activity stamp alone when none is new", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			yield* db.transaction(appendBatch(id, [step(1), step(2)], AT));

			const overlapping = yield* db.transaction(appendBatch(id, [step(2), step(3)], LATER));
			const again = yield* db.transaction(appendBatch(id, [step(1), step(2), step(3)], new Date("2026-11-19T00:00:00.000Z")));

			expect(overlapping).toEqual({ stored: [step(3)], duplicates: 1 });
			expect(again).toEqual({ stored: [], duplicates: 3 });
			expect((yield* eventsOf(id)).map((row) => [row.seq, row.createdAt])).toEqual([
				[1, AT],
				[2, AT],
				[3, LATER],
			]);
			expect(yield* activityOf(id)).toEqual(LATER);
		}),
	);

	it.effect("stores an event once when one batch carries it twice", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;

			const appended = yield* db.transaction(appendBatch(id, [step(1), step(1)], AT));

			expect(appended).toEqual({ stored: [step(1)], duplicates: 1 });
			expect((yield* eventsOf(id)).map((row) => row.seq)).toEqual([1]);
		}),
	);

	it.effect("fails with ThreadGone for a thread that is not there, and stores nothing", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const gone = "00000000-0000-4000-8000-000000000000";

			const failure = yield* db.transaction(appendBatch(gone, [step(1), unattended(2)], AT)).pipe(Effect.flip);

			expect(failure).toEqual(new ThreadGone({ threadId: gone }));
			expect(failure.message).toBe(`Thread ${gone} no longer exists`);
			expect(yield* eventsOf(gone)).toEqual([]);
			expect(yield* pushesOf(gone)).toEqual([]);
		}),
	);

	it.effect("leaves no event, push or sub-agent row of a batch whose transaction rolls back, and the same batch sent again stores them all", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			const events = [
				step(1, { toolCalls: [delegated("call-1", { description: "Explore logs", prompt: "grep 500" })] }),
				step(2, { path: ["call-1"], ts: LATER }),
				unattended(3),
			];

			const failure = yield* db
				.transaction(
					Work.gen(function* () {
						yield* appendBatch(id, events, AT);
						return yield* Work.fail(new Refused());
					}),
				)
				.pipe(Effect.flip);
			const rolledBack = [yield* eventsOf(id), yield* pushesOf(id), yield* sessionsOf(id), yield* activityOf(id)];
			const appended = yield* db.transaction(appendBatch(id, events, AT));

			expect(failure).toEqual(new Refused());
			expect(rolledBack).toEqual([[], [], [], null]);
			expect(appended).toEqual({ stored: events, duplicates: 0 });
			expect((yield* eventsOf(id)).map((row) => row.seq)).toEqual([1, 2, 3]);
			expect(yield* pushesOf(id)).toEqual([{ kind: "ask_refused", askId: ASK }]);
			// The call and the lane's first step came in one batch: the row reads the call all the same.
			expect(yield* sessionsOf(id)).toEqual([
				{ sessionId: "call-1", parentSessionId: null, title: "Explore logs", task: "grep 500", state: "running", startedAt: AT, endedAt: null },
			]);
		}),
	);

	it.effect("brings a sub-agent's row up to date again from an event the thread already holds, when its batch is sent again", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			const events = [session(1, { title: "Investigate pool", task: "check pool limits", state: "running" })];
			yield* db.transaction(appendBatch(id, events, AT));
			yield* stored((client) => client.subagentSession.deleteMany({ where: { threadId: id } }));

			const again = yield* db.transaction(appendBatch(id, events, LATER));

			expect(again).toEqual({ stored: [], duplicates: 1 });
			expect((yield* sessionsOf(id)).map((row) => [row.sessionId, row.title, row.state])).toEqual([["sub-1", "Investigate pool", "running"]]);
		}),
	);
});

layer(Database.layerTest, SETUP)("a batch's sub-agent rows", (it) => {
	it.effect("a sub-agent's own session events make its row under its parent, then bring it up to date and end it", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;

			yield* db.transaction(
				appendBatch(
					id,
					[
						session(1, { path: ["parent-session"], title: "Investigate pool", task: "check pool limits", state: "running", canCancel: true }),
						session(2, { phase: "state", title: "Investigate pool", task: "", state: "completed", canCancel: false }, LATER),
					],
					AT,
				),
			);

			const row = yield* db.read(SubagentSessions.one(id, "sub-1"));
			expect({ ...row, id: undefined }).toEqual({
				id: undefined,
				threadId: id,
				sessionId: "sub-1",
				parentSessionId: "parent-session",
				title: "Investigate pool",
				task: "check pool limits",
				state: "completed",
				canCancel: false,
				startedAt: AT,
				endedAt: LATER,
			});
		}),
	);

	it.effect("names a lane's row from its delegate call's description, else the call's name argument, else the lane's label, else the tool, else Sub-agent; a nested lane sits under the one before it", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;

			yield* db.transaction(
				appendBatch(
					id,
					[
						step(1, {
							toolCalls: [
								delegated("a-described", { description: "Explore logs", prompt: "grep 500", name: "ignored" }),
								delegated("b-named", { name: "Explore DB" }),
								delegated("d-bare", {}),
							],
						}),
						step(2, { path: ["a-described"] }),
						step(3, { path: ["b-named"] }),
						step(4, { path: ["c-labelled"], label: "Worker 1" }),
						step(5, { path: ["d-bare"] }),
						step(6, { path: ["e-unknown"] }),
						step(7, { path: ["e-unknown", "f-nested"], label: "Inner" }),
					],
					AT,
				),
			);

			expect((yield* sessionsOf(id)).map((row) => [row.sessionId, row.parentSessionId, row.title, row.task])).toEqual([
				["a-described", null, "Explore logs", "grep 500"],
				["b-named", null, "Explore DB", ""],
				["c-labelled", null, "Worker 1", ""],
				["d-bare", null, "delegate", ""],
				["e-unknown", null, "Sub-agent", ""],
				["f-nested", "e-unknown", "Inner", ""],
			]);
		}),
	);

	it.effect("a delegate call's result ends its running row as completed or failed at the result's time, and a row already ended keeps its state", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			yield* db.transaction(appendBatch(id, [step(1, { path: ["call-ok"] }), step(2, { path: ["call-bad"] })], AT));

			yield* db.transaction(appendBatch(id, [result(3, "call-ok", true), result(4, "call-bad", false)], LATER));
			yield* db.transaction(appendBatch(id, [result(5, "call-ok", false, new Date("2026-11-19T00:00:00.000Z"))], LATER));

			expect((yield* sessionsOf(id)).map((row) => [row.sessionId, row.state, row.endedAt])).toEqual([
				["call-bad", "failed", LATER],
				["call-ok", "completed", LATER],
			]);
		}),
	);

	it.effect("a delegate call's result does not end a row whose sub-agent sends its own session events", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;

			yield* db.transaction(
				appendBatch(id, [session(1, { sessionId: "own-1", title: "Own", task: "work", state: "running" }), result(2, "own-1", true)], AT),
			);

			expect((yield* sessionsOf(id)).map((row) => [row.sessionId, row.state, row.endedAt])).toEqual([["own-1", "running", null]]);
		}),
	);
});

layer(Database.layerTest, SETUP)("a thread's record", (it) => {
	it.effect("the last seq is -1 for a thread with no event, and the highest one stored after", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;

			const empty = yield* db.read(ThreadEvents.lastSeq(id));
			yield* db.transaction(appendBatch(id, [step(4), step(9), step(6)], AT));

			expect(empty).toBe(-1);
			expect(yield* db.read(ThreadEvents.lastSeq(id))).toBe(9);
		}),
	);

	it.effect("clearing for a rerun removes the thread's events, stored prompts and citations of it, moves its generation on and zeroes its lost count; another thread keeps its own", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			const other = yield* thread;
			yield* db.transaction(
				Work.gen(function* () {
					yield* appendBatch(id, [step(1), step(2)], AT);
					yield* appendBatch(other, [step(1)], AT);
					yield* TurnInputs.record(id, { id: "input-cleared", seq: 1, attempt: 1, chars: 2, parts: "[]" });
					yield* TurnInputs.record(other, { id: "input-kept", seq: 1, attempt: 1, chars: 2, parts: "[]" });
					yield* ThreadEvents.lost(id, 3);
				}),
			);
			yield* stored((client) =>
				client.messageCitation.create({ data: { threadId: other, sourceThreadId: id, sourceKey: "main:1", sourceTurn: 1 } }),
			);

			const removed = yield* db.transaction(ThreadEvents.clear(id));

			expect(removed).toBe(2);
			expect(yield* eventsOf(id)).toEqual([]);
			expect(yield* db.read(TurnInputs.one(id, "input-cleared"))).toBe(null);
			expect(yield* stored((client) => client.messageCitation.count({ where: { sourceThreadId: id } }))).toBe(0);
			expect(
				yield* stored((client) =>
					client.thread.findUniqueOrThrow({ where: { id }, select: { eventGeneration: true, eventsLost: true } }),
				),
			).toEqual({ eventGeneration: 1, eventsLost: 0 });
			expect((yield* eventsOf(other)).map((row) => row.seq)).toEqual([1]);
			expect((yield* db.read(TurnInputs.one(other, "input-kept")))?.chars).toBe(2);
		}),
	);

	it.effect("storing a prompt for a thread that is not there fails with ThreadGone", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const gone = "00000000-0000-4000-8000-000000000001";

			const failure = yield* db
				.transaction(TurnInputs.record(gone, { id: "input-gone", seq: 1, attempt: 1, chars: 0, parts: "[]" }))
				.pipe(Effect.flip);

			expect(failure).toEqual(new ThreadGone({ threadId: gone }));
			expect(yield* db.read(TurnInputs.one(gone, "input-gone"))).toBe(null);
		}),
	);

	it.effect("a stored prompt is read back by its thread and id, and not through another thread", () =>
		Effect.gen(function* () {
			const db = yield* Database;
			const id = yield* thread;
			const other = yield* thread;

			yield* db.transaction(TurnInputs.record(id, { id: "input-1", seq: 3, attempt: 2, chars: 5, parts: '[{"type":"text"}]' }));

			const row = yield* db.read(TurnInputs.one(id, "input-1"));
			expect({ ...row, createdAt: undefined }).toEqual({
				id: "input-1",
				threadId: id,
				seq: 3,
				attempt: 2,
				chars: 5,
				parts: '[{"type":"text"}]',
				createdAt: undefined,
			});
			expect(yield* db.read(TurnInputs.one(other, "input-1"))).toBe(null);
		}),
	);
});
