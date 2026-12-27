// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	asksLeftOpen,
	pendingAsks,
	projectAsks,
	queuedLeftWaiting,
} from "./ask-projection.js";
import { parseEventRows } from "./thread-run.js";
import {
	AnswerAskSchema,
	AskAnswerSchema,
	answerRequiresHost,
	PendingAskSchema,
	questionTimeoutFrom,
	toAskAnswer,
	AskPermissionSchema,
} from "./asks.js";
import { ASK_OPTIONS_MAX } from "./asks-values.js";
import { type CanonicalEvent, CanonicalEventSchema } from "./thread-run.js";

const THREAD = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ASK = "0b3c2f1e-1111-4222-8333-444455556666";
const LEGACY = "8c8b1c0e-0d55-4f27-9f0a-3e7d1d1b6b11";
const base = {
	runId: THREAD,
	branchId: "run",
	path: [],
	label: null,
	ts: "2026-11-07T10:00:00.000Z",
};

const question = {
	askId: ASK,
	threadId: THREAD,
	kind: "question" as const,
	requiresHost: false,
	source: { kind: "agent" as const },
	title: "Which environment?",
	openedAt: base.ts,
	questions: [
		{
			id: "env",
			prompt: "Which environment?",
			multiSelect: false,
			allowOther: true,
			options: [
				{ id: "staging", label: "Staging" },
				{ id: "prod", label: "Production", preview: "kubectl -n prod" },
			],
		},
	],
};

describe("PendingAsk and AskAnswer (#1024)", () => {
	it("a question ask round-trips; options are 1 to ASK_OPTIONS_MAX", () => {
		expect(PendingAskSchema.parse(question)).toEqual(question);
		const parses = (count: number) =>
			PendingAskSchema.safeParse({
				...question,
				questions: [
					{
						...question.questions[0],
						options: Array.from({ length: count }, (_, i) => ({
							id: `o${i}`,
							label: `Option ${i}`,
						})),
					},
				],
			}).success;
		expect(
			[0, 1, ASK_OPTIONS_MAX, ASK_OPTIONS_MAX + 1].map(parses),
		).toEqual([false, true, true, false]);
		const picks = (count: number) =>
			AskAnswerSchema.safeParse({
				kind: "question",
				answers: { q1: { options: Array.from({ length: count }, (_, i) => `o${i}`) } },
			}).success;
		expect([ASK_OPTIONS_MAX, ASK_OPTIONS_MAX + 1].map(picks)).toEqual([
			true,
			false,
		]);
	});

	it("each answer kind parses; a secret has no answer variant", () => {
		for (const a of [
			{ kind: "permission", decision: "deny", reason: "use staging" },
			{ kind: "permission", decision: "approve", scope: "tree" },
			{ kind: "question", answers: { env: { options: ["prod"], other: "and canary" } } },
			{ kind: "input", values: { name: "x", n: 2, ok: true } },
			{ kind: "decline" },
		])
			expect(AskAnswerSchema.parse(a)).toEqual(a);
		expect(AskAnswerSchema.safeParse({ kind: "secret", value: "x" }).success).toBe(
			false,
		);
	});

	it("the legacy { decision, always } body still parses, as a permission answer", () => {
		const legacy = AnswerAskSchema.parse({
			askId: ASK,
			decision: "approve",
			always: true,
		});
		expect(toAskAnswer(legacy)).toEqual({
			kind: "permission",
			decision: "approve",
			scope: "always",
		});
		expect(toAskAnswer(AnswerAskSchema.parse({ askId: ASK }))).toBeNull();
		const answered = AnswerAskSchema.parse({
			askId: ASK,
			answer: { kind: "decline" },
		});
		expect(toAskAnswer(answered)).toEqual({ kind: "decline" });
	});

	it("a tool's ask, or any tree answer, needs the host", () => {
		const tool = { requiresHost: true };
		const agent = { requiresHost: false };
		expect(answerRequiresHost(tool, { kind: "decline" })).toBe(true);
		expect(
			answerRequiresHost(agent, {
				kind: "permission",
				decision: "approve",
				scope: "tree",
			}),
		).toBe(true);
		expect(
			answerRequiresHost(agent, { kind: "permission", decision: "approve" }),
		).toBe(false);
	});
});

describe("projectAsks: legacy and new events in one shape (#1024)", () => {
	const events: CanonicalEvent[] = [
		{
			...base,
			kind: "permission_ask",
			seq: 1,
			askId: LEGACY,
			title: "Run kubectl",
			detail: "kubectl get pods",
			toolKind: "execute",
			expiresAt: base.ts,
		},
		{ ...base, kind: "ask_opened", seq: 2, ask: question },
		{ ...base, kind: "permission_answer", seq: 3, askId: LEGACY, outcome: "denied" },
	].map((e) => CanonicalEventSchema.parse(e));

	it("maps a permission_ask to a permission PendingAsk and closes it with its answer", () => {
		const all = projectAsks(THREAD, events);
		expect(all.map((a) => [a.ask.askId, a.closed?.outcome ?? null])).toEqual([
			[LEGACY, "denied"],
			[ASK, null],
		]);
		expect(all[0]?.ask).toMatchObject({
			kind: "permission",
			source: { kind: "agent" },
			requiresHost: false,
			permission: { toolKind: "execute", command: "kubectl get pods", options: [] },
		});
	});

	it("a request and a question of 75,000 characters parse whole", () => {
		const long = "x".repeat(75_000);
		const event = CanonicalEventSchema.parse({ ...base, seq: 1, kind: "permission_ask", askId: LEGACY, title: long, detail: long, toolKind: "execute" });
		const [ask] = pendingAsks(THREAD, [event]);
		expect(PendingAskSchema.parse(ask)).toMatchObject({ title: long, permission: { command: long } });
		const question = { id: "q", prompt: long, multiSelect: false, allowOther: false, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] };
		expect(PendingAskSchema.parse({ ...ask, kind: "question", questions: [question] }).questions?.[0]?.prompt).toBe(long);
	});

	it("a permission_ask with no expiresAt projects to an ask with no expiry, and one with it keeps it (#1334)", () => {
		const open = (extra: Record<string, unknown>) =>
			CanonicalEventSchema.parse({
				...base,
				kind: "permission_ask",
				seq: 1,
				askId: LEGACY,
				title: "Run kubectl",
				detail: "kubectl get pods",
				toolKind: "execute",
				...extra,
			});
		const [waits] = projectAsks(THREAD, [open({})]);
		expect(waits?.ask).toMatchObject({ askId: LEGACY, kind: "permission" });
		expect(waits?.ask).not.toHaveProperty("expiresAt");
		expect(pendingAsks(THREAD, [open({})]).map((a) => a.askId)).toEqual([LEGACY]);
		const [lapses] = projectAsks(THREAD, [open({ expiresAt: base.ts })]);
		expect(lapses?.ask.expiresAt).toBe(base.ts);
	});

	it("pendingAsks keeps only what still waits, and ask_closed closes a new ask", () => {
		expect(pendingAsks(THREAD, events).map((a) => a.askId)).toEqual([ASK]);
		const closed = [
			...events,
			CanonicalEventSchema.parse({
				...base,
				kind: "ask_closed",
				seq: 4,
				askId: ASK,
				outcome: "answered",
				answer: { kind: "question", answers: { env: { options: ["prod"] } } },
			}),
		];
		expect(pendingAsks(THREAD, closed)).toEqual([]);
		expect(projectAsks(THREAD, closed)[1]?.closed?.answer).toEqual({
			kind: "question",
			answers: { env: { options: ["prod"] } },
		});
	});
});

const RECOVERY_RUN = "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const M1 = "0b3c2f1e-1111-4222-8333-444455556666";
const M2 = "8c8b1c0e-0d55-4f27-9f0a-3e7d1d1b6b11";
const A1 = "1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const A2 = "2e3f4051-6b7c-4d8e-9fa0-1b2c3d4e5f60";
const A3 = "3f405162-7c8d-4e9f-a0b1-2c3d4e5f6071";
const rbase = { runId: RECOVERY_RUN, branchId: "run", path: [], label: null, ts: "2026-11-07T10:00:00.000Z" };
const ask = (askId: string, source: Record<string, unknown>) => ({
	askId,
	threadId: RECOVERY_RUN,
	kind: "question",
	requiresHost: false,
	source,
	title: "Which env?",
	openedAt: rbase.ts,
});

describe("boot recovery (#1024)", () => {
	it("a queued message is recovered as it last stood: edits folded in, withdrawals dropped", () => {
		const events = [
			{ ...rbase, seq: 1, kind: "message_queued", messageId: M1, text: "check the pool" },
			{ ...rbase, seq: 2, kind: "message_queued", messageId: M2, text: "never mind" },
			{ ...rbase, seq: 3, kind: "message_edited", messageId: M1, text: "check the pool size" },
			{ ...rbase, seq: 4, kind: "message_withdrawn", messageId: M2 },
		] as CanonicalEvent[];
		expect(queuedLeftWaiting(events).map((q) => [q.messageId, q.text])).toEqual([
			[M1, "check the pool size"],
		]);
	});

	it("an engine ask left open is closed; a delivered message or a closed ask is not; a tool's ask stays", () => {
		const events = [
			{ ...rbase, seq: 1, kind: "permission_ask", askId: A1, title: "Run kubectl", detail: null, toolKind: "execute", expiresAt: rbase.ts },
			{ ...rbase, seq: 2, kind: "ask_opened", ask: ask(A2, { kind: "agent" }) },
			{ ...rbase, branchId: "asks", seq: 3, kind: "ask_opened", ask: { ...ask(A3, { kind: "tool", tool: "act", requestId: "r" }), requiresHost: true } },
			{ ...rbase, seq: 4, kind: "message_queued", messageId: M1, text: "x" },
			{ ...rbase, seq: 5, kind: "operator_message", messageId: M1, text: "x", mode: "queue", delivered: true },
		] as CanonicalEvent[];
		expect(asksLeftOpen(events)).toEqual({
			legacy: [{ askId: A1, branchId: "run" }],
			asks: [{ askId: A2, branchId: "run" }],
		});
		expect(queuedLeftWaiting(events)).toEqual([]);
		const closed = [
			...events,
			{ ...rbase, seq: 6, kind: "ask_closed", askId: A2, outcome: "answered" },
		] as CanonicalEvent[];
		expect(asksLeftOpen(closed).asks).toEqual([]);
	});
});

describe("the question wait setting (#1024)", () => {
	it("reads minutes, caps a day, and ignores a value that is not a positive number or not JSON", () => {
		expect(questionTimeoutFrom("45")).toBe(45 * 60_000);
		expect(questionTimeoutFrom("100000")).toBe(24 * 60 * 60_000);
		for (const raw of [undefined, "0", "-3", '"x"', "abc", "{"])
			expect(questionTimeoutFrom(raw)).toBeUndefined();
	});
});

describe("parseEventRows (#1024)", () => {
	it("skips a corrupt or unknown row instead of throwing, so recovery goes on", () => {
		const good = {
			runId: "6a3b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
			branchId: "run",
			path: [],
			label: null,
			ts: "2026-11-07T10:00:00.000Z",
			seq: 1,
			kind: "message_withdrawn",
			messageId: "0b3c2f1e-1111-4222-8333-444455556666",
		};
		const rows = [{ event: "{not json" }, { event: '{"kind":"nope"}' }, { event: JSON.stringify(good) }];
		expect(parseEventRows(rows).map((e) => e.kind)).toEqual(["message_withdrawn"]);
	});
});

describe("an ask with a long title", () => {
	const title = `kubectl -n prod get pods -o json | ${"x".repeat(493)}`;

	it("a permission_ask over 500 characters projects to an ask PendingAskSchema accepts with the exact same title", () => {
		const [ask] = pendingAsks(THREAD, [
			{ ...base, seq: 1, kind: "permission_ask", askId: LEGACY, title, detail: null, toolKind: "execute" },
		] as CanonicalEvent[]);
		expect(title).toHaveLength(528);
		expect(PendingAskSchema.parse(ask).title).toBe(title);
	});

	it("an ask_opened event with a title over 500 characters parses through CanonicalEventSchema with it kept", () => {
		const event = CanonicalEventSchema.parse({
			...base,
			seq: 1,
			kind: "ask_opened",
			ask: { ...question, title },
		});
		expect(event).toMatchObject({ kind: "ask_opened", ask: { title } });
	});
});

describe("an approval carries nothing worked out from its command", () => {
	it("has the agent's reason and no action facts", () => {
		const sent = { toolKind: "act", options: [], says: "List files" };
		expect(
			AskPermissionSchema.parse({
				...sent,
				action: { kind: "merge", host: "github", number: 7 },
			}),
		).toEqual(sent);
	});
});
