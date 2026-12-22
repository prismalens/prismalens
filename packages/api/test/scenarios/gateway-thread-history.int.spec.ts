// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A thread reads the last answer of a completed chat and finds chats by title. Real
 * SQLite and the real gateway tools; only the rows a finished chat leaves behind are written directly.
 */
import { randomUUID } from "node:crypto";
import { executeTool, resultValue } from "@prismalens/integrations/harness";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 15_000 }); // a booted app with real SQLite; 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();

// Reads and title searches only look rows up by id or title, so one project serves them; the tests that
// count a project's threads or need a second project make their own.
let shared: string;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const MAIN = "run";
const TS = "2026-12-01T10:00:00.000Z";

async function project(name: string): Promise<string> {
	const added = await pl.api<{ id: string }>("/repositories/source", {
		method: "POST",
		body: { source: pl.localRepo(`${name}-${randomUUID().slice(0, 6)}`) },
	});
	return added.id;
}

async function chat(repositoryId: string, title: string, status = "completed", model: string | null = "opus") {
	return (
		await (await pl.prisma()).investigation.create({
			data: { kind: "chat", status, title, repositoryId, harness: "claude-code", model },
		})
	).id;
}

interface Step {
	path?: string[];
	seq: number;
	text: string;
	toolCalls?: { toolCallId: string; name: string; args: Record<string, unknown> }[];
	branchId?: string;
	foldedBy?: string;
}

/** An agent_step row as the engine stores it, one per seq on a branch. */
async function steps(threadId: string, rows: Step[]): Promise<void> {
	const db = await pl.prisma();
	for (const s of rows) {
		const branchId = s.branchId ?? MAIN;
		await db.investigationEvent.create({
			data: {
				investigationId: threadId,
				seq: s.seq,
				branchId,
				foldedBy: s.foldedBy ?? null,
				event: JSON.stringify({
					kind: "agent_step",
					runId: threadId,
					branchId,
					path: s.path ?? [],
					seq: s.seq,
					ts: TS,
					text: s.text,
					toolCalls: s.toolCalls ?? [],
				}),
			},
		});
	}
}

const TOOL = [{ toolCallId: "t1", name: "Bash", args: { command: "ls" } }];

interface Answer {
	seq: number;
	branchId: string;
	text: string;
	truncated: boolean;
	agent: string;
	model: string | null;
}

interface ReadValue {
	eventsLost?: number;
	answer: Answer | null;
	page?: { steps: { seq: number; text: string }[]; nextSeq: number | null };
	error?: string;
}

interface ListValue {
	incomplete?: boolean;
	threads: { id: string }[];
}

async function call<T>(runId: string, name: string, args: Record<string, unknown>) {
	const tool = (await pl.gateway()).tools.find((t) => t.name === name);
	if (!tool) throw new Error(`no tool ${name}`);
	const out = await executeTool(tool, args, { runId, signal: new AbortController().signal });
	return { isError: out.isError, value: resultValue(out.output) as T };
}

const read = (runId: string, args: Record<string, unknown>) => call<ReadValue>(runId, "pl_thread_read", args);
const list = (runId: string, args: Record<string, unknown>) => call<ListValue>(runId, "pl_thread_list", args);

describe("pl_thread_read answers", () => {
	it("Given a completed chat, Then a scoped sibling reads its last agent_step as the answer, with who gave it, and no paging", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Answered chat");
		await steps(done, [
			{ seq: 1, text: "Looking at the pool.", toolCalls: TOOL },
			{ seq: 2, text: "The pool is exhausted because retries hold connections." },
		]);
		const out = await read(reader, { threadId: done });
		expect(out.isError).toBe(false);
		expect(out.value.answer).toEqual({
			seq: 2,
			branchId: MAIN,
			text: "The pool is exhausted because retries hold connections.",
			truncated: false,
			agent: "claude-code",
			model: "opus",
		});
		expect(out.value).not.toHaveProperty("page");
	});

	it("Given a completed thread stored as a report before reports were retired, Then it reads as a chat with its last reply as the answer", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Saved report");
		await (await pl.prisma()).investigation.update({ where: { id: done }, data: { kind: "report" } });
		await steps(done, [{ seq: 1, text: "Retries hold the pool's connections." }]);
		const out = await read(reader, { threadId: done });
		expect(out.value).toMatchObject({
			kind: "chat",
			answer: { seq: 1, text: "Retries hold the pool's connections." },
		});
	});

	it.each([
		["a fenced report after prose", 'The pool ran dry.\n\n```json\n{"summary":"pool saturated","rootCause":"retries"}\n```', "The pool ran dry."],
		["a cut-off report after prose", 'The pool ran dry.\n\n```json\n{"summary":"pool satu', "The pool ran dry."],
		["only a bare report", '{"summary":"pool saturated","rootCause":"retries"}', null],
		["a fenced report between prose", 'Before.\n\n```json\n{"summary":"pool saturated","rootCause":"retries"}\n```\n\nAfter.', "Before."],
		["a cut-off report with its fields reordered", 'Answer.\n```json\n{"rootCause":null,"summary":"pool satu', "Answer."],
		["a report with its fields reordered", 'The pool ran dry.\n{"rootCause":null,"summary":"pool saturated"}', "The pool ran dry."],
	])("Given a saved report thread whose last reply is %s, Then the answer keeps only the prose, never the report", async (_name, text, prose) => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Saved report");
		await (await pl.prisma()).investigation.update({ where: { id: done }, data: { kind: "report" } });
		await steps(done, [{ seq: 1, text }]);
		const out = await read(reader, { threadId: done });
		expect(out.isError).toBe(false);
		expect(out.value).toHaveProperty("answer");
		expect(out.value.answer?.text ?? null).toBe(prose);
	});

	it("Given a saved report thread, Then a sibling that is not linked gets no page of its steps", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Saved report");
		await (await pl.prisma()).investigation.update({ where: { id: done }, data: { kind: "report" } });
		await steps(done, [{ seq: 1, text: "A step." }]);
		const out = await read(reader, { threadId: done, limit: 2 });
		expect(out.isError).toBe(false);
		expect(out.value).not.toHaveProperty("page");
	});

	it("Given the final agent_step only called a tool, Then the answer is null, not an earlier step's text", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Tool-only finish");
		await steps(done, [
			{ seq: 1, text: "Checking the logs now." },
			{ seq: 2, text: "", toolCalls: TOOL },
		]);
		const out = await read(reader, { threadId: done });
		expect(out.isError).toBe(false);
		expect(out.value.answer).toBeNull();
	});

	it("A child tool argument named path cannot hide the top-level reply", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Nested tool");
		await steps(done, [
			{ seq: 1, text: "Parent answer" },
			{ seq: 2, text: "", path: ["child"], toolCalls: [{ toolCallId: "child-call", name: "Read", args: { path: [] } }] },
		]);
		const out = await read(reader, { threadId: done });
		expect(out.value.answer).toMatchObject({ seq: 1, text: "Parent answer" });
	});

	it("A chat with lost events reports the count and withholds an unverifiable answer", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Incomplete transcript");
		await steps(done, [{ seq: 1, text: "Earlier turn" }]);
		await (await pl.prisma()).investigation.update({ where: { id: done }, data: { eventsLost: 2 } });
		const out = await read(reader, { threadId: done });
		expect(out.value).toMatchObject({ answer: null, eventsLost: 2 });
	});

	it("Given a folded final step, Then the answer is the last step that is not folded", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Rewound chat");
		await steps(done, [
			{ seq: 1, text: "First answer, kept." },
			{ seq: 2, text: "Second answer, rewound away.", foldedBy: randomUUID() },
		]);
		const out = await read(reader, { threadId: done });
		expect(out.value.answer).toMatchObject({ seq: 1, text: "First answer, kept." });
	});

	it("Given a later step on another branch, Then the answer is still the chat's own branch, named by branchId", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Chat with an engine branch");
		await steps(done, [
			{ seq: 1, text: "Answer on the chat's branch." },
			{ seq: 9, text: "A parallel engine branch's step.", branchId: "engine-branch-2" },
		]);
		const out = await read(reader, { threadId: done });
		expect(out.value.answer).toMatchObject({ seq: 1, branchId: MAIN, text: "Answer on the chat's branch." });
	});

	it("Given an answer over 1000 characters, Then it is cut to 1000 and marked truncated", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Long answer");
		await steps(done, [{ seq: 1, text: `${"a".repeat(1_000)}TAIL` }]);
		const out = await read(reader, { threadId: done });
		expect(out.value.answer).toMatchObject({ text: "a".repeat(1_000), truncated: true });
	});

	it("Given an answer of exactly 1000 characters, Then it is whole and not truncated", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Exact answer");
		await steps(done, [{ seq: 1, text: "b".repeat(1_000) }]);
		const out = await read(reader, { threadId: done });
		expect(out.value.answer).toMatchObject({ text: "b".repeat(1_000), truncated: false });
	});

	it("Then a scoped sibling that is not linked may request a bounded page, limit and afterSeq, oldest first", async () => {
		const reader = await chat(shared, "Reader", "running");
		const done = await chat(shared, "Paged chat");
		await steps(done, [
			{ seq: 1, text: "one" },
			{ seq: 2, text: "two" },
			{ seq: 3, text: "three" },
			{ seq: 4, text: "four" },
		]);
		const first = await read(reader, { threadId: done, limit: 2 });
		expect(first.value.page).toEqual({
			steps: [
				{ seq: 1, text: "one" },
				{ seq: 2, text: "two" },
			],
			nextSeq: 2,
		});
		const next = await read(reader, { threadId: done, afterSeq: 2, limit: 2 });
		expect(next.value.page).toEqual({
			steps: [
				{ seq: 3, text: "three" },
				{ seq: 4, text: "four" },
			],
			nextSeq: null,
		});
	});

	it.each([
		["a plain read", (threadId: string) => ({ threadId })],
		["a limited page", (threadId: string) => ({ threadId, limit: 5 })],
		["a page after a seq", (threadId: string) => ({ threadId, afterSeq: -1 })],
	])("Given a thread outside the reader's project and unlinked, Then %s is not_found and carries nothing", async (_name, args) => {
		const theirs = await project("theirs");
		const outsider = await chat(shared, "Outsider", "running");
		const done = await chat(theirs, "Someone else's chat");
		await steps(done, [{ seq: 1, text: "A private answer." }]);
		const out = await read(outsider, args(done));
		expect(out.isError).toBe(true);
		expect(out.value).toMatchObject({ error: "not_found" });
		expect(JSON.stringify(out.value)).not.toContain("A private answer.");
	});
});

describe("pl_thread_list query", () => {
	it("Given a query, Then only scoped threads whose title contains it are listed", async () => {
		const other = await project("search-other");
		const caller = await chat(shared, "Caller", "running");
		const hit = await chat(shared, "Fix the checkout pool leak");
		await chat(shared, "Review the docs");
		await chat(other, "Checkout pool in another project");
		const out = await list(caller, { query: "checkout pool" });
		expect(out.isError).toBe(false);
		expect(out.value.threads.map((t) => t.id)).toEqual([hit]);
	});

	it.each([
		["_", "Fix a_b leak", "Fix axb leak"],
		["%", "Cut 100% of retries", "Cut 100 of retries"],
	])("Given a query with %s, Then it matches the character literally, not as a wildcard", async (char, literal, lookalike) => {
		const own = await project("search-literal");
		const caller = await chat(own, "Caller", "running");
		const hit = await chat(own, literal);
		await chat(own, lookalike);
		const out = await list(caller, { query: char });
		expect(out.isError).toBe(false);
		expect(out.value.threads.map((t) => t.id)).toEqual([hit]);
	});

	it("A literal search signals an incomplete scan after 500 wildcard candidates", async () => {
		const repositoryId = await project("bounded");
		const caller = await chat(repositoryId, "Caller", "running");
		await (await pl.prisma()).investigation.createMany({
			data: Array.from({ length: 501 }, (_, i) => ({ repositoryId, title: `Build ${i}`, kind: "chat", status: "completed" })),
		});
		const out = await list(caller, { query: "Build_" });
		expect(out.value).toEqual({ threads: [], incomplete: true });
	});

	it("Given a query that matches nothing, Then the list is empty, not everything", async () => {
		const caller = await chat(shared, "Caller", "running");
		await chat(shared, "Fix the pool");
		const out = await list(caller, { query: "zzz-no-such-title" });
		expect(out.isError).toBe(false);
		expect(out.value.threads).toEqual([]);
	});

	it("Given no query, Then every other thread of the project is listed", async () => {
		const own = await project("search-all"); // lists every other thread of its project, so it needs its own
		const caller = await chat(own, "Caller", "running");
		const a = await chat(own, "Alpha");
		const b = await chat(own, "Beta");
		const out = await list(caller, {});
		expect(out.value.threads.map((t) => t.id).sort()).toEqual([a, b].sort());
	});
});
