// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, OpenThread, ThreadFeed, ThreadIndex } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 5_000 }); // slowest test ~0.4 s; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp();
const RUN = "0b3c2f1e-1111-4222-8333-444444444444";
/** One step of the plan: a search of the events by thread and position, `on` those terms. */
const byOrdinal = (table: string, on: string) =>
	`SEARCH ${table} USING INDEX thread_events_threadId_ordinal_idx (${on})`;
const AT_ORDINALS = byOrdinal("main.thread_events", "threadId=? AND ordinal=?");
const LONG = "é".repeat(20_000);
/** What a page shows of it. */
const CUT = LONG.slice(0, 2048);

const at = (n: number) => new Date(Date.UTC(2026, 10, 12, 8, 0, n)).toISOString();
const base = (seq: number) => ({
	runId: RUN,
	branchId: "main",
	path: [] as string[],
	seq,
	ts: at(seq),
});
const asked = (seq: number, text: string): CanonicalEvent => ({
	kind: "operator_message",
	...base(seq),
	text,
	mode: "queue",
	delivered: true,
});
const called = (seq: number, id: string): CanonicalEvent => ({
	kind: "agent_step",
	...base(seq),
	text: "",
	toolCalls: [{ toolCallId: id, name: "Bash", args: { command: "ls" } }],
});
const result = (seq: number, id: string, preview: string): CanonicalEvent => ({
	kind: "tool_result",
	...base(seq),
	result: {
		name: "Bash",
		toolCallId: id,
		source: "ls",
		ok: false,
		error: "exit 1",
		preview,
	},
});

async function make(title: string, list: CanonicalEvent[] = []) {
	const prisma = await pl.prisma();
	const { id } = await prisma.thread.create({
		data: { status: "completed", title, lastTurnOutcome: "answered" },
	});
	for (const e of list) await store(id, e);
	return id;
}

async function store(threadId: string, e: CanonicalEvent, raw = JSON.stringify(e)) {
	const prisma = await pl.prisma();
	return prisma.threadEvent.create({
		data: { threadId, seq: e.seq, branchId: e.branchId, event: raw },
	});
}

/** How SQLite does each statement that reads stored events while `work` runs: every search, scan and sort. */
async function eventReads(work: () => Promise<unknown>): Promise<string[]> {
	const { observeSqliteCalls, prisma } = await import("../../src/store/index.js");
	const read: string[] = [];
	const stop = observeSqliteCalls((_kind, _waited, _ahead, { sql }) => {
		if (sql && /^\s*SELECT/i.test(sql) && sql.includes("thread_events"))
			read.push(sql);
	});
	await work().finally(stop);
	const steps: string[] = [];
	for (const sql of read) {
		const plan = await prisma.$queryRawUnsafe<{ detail: string }[]>(
			`EXPLAIN QUERY PLAN ${sql}`,
			...Array.from(sql.matchAll(/\?/g), () => null),
		);
		steps.push(
			...plan.flatMap(({ detail }) => (/^(SEARCH|SCAN|USE)/.test(detail) ? [detail] : [])),
		);
	}
	return steps;
}

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});

describe("Reading a long thread's stored events", () => {
	it("finds the events of an open, and one event in full, by their ordinals", async () => {
		const id = await make("By ordinal", [
			asked(0, "Look"),
			called(1, "a"),
			result(2, "a", LONG),
		]);
		const cold = await eventReads(() =>
			pl.api<OpenThread>(`${threadPath(id)}/window`),
		);
		expect(cold).toEqual([
			byOrdinal("thread_events", "threadId=? AND ordinal>? AND ordinal<?"),
			AT_ORDINALS, // the page
			AT_ORDINALS, // the thread's state
		]);
		const full = await eventReads(() =>
			pl.api(`${threadPath(id)}/window/event?gen=0&key=main%3A2`),
		);
		expect(full).toEqual([AT_ORDINALS]);
	});

	it("shows a long failed result beside its call, cut for the page and whole on request", async () => {
		const id = await make("Long result", [
			asked(0, "Look"),
			called(1, "a"),
			result(2, "a", LONG),
		]);
		const open = await pl.api<OpenThread>(`${threadPath(id)}/window`);
		expect(open.index.turns[0]).toMatchObject({ steps: 1, failed: 1 });
		expect(open.page.items.map((i) => i.key)).toEqual(["main:0", "main:1", "main:2"]);
		const item = open.page.items[2];
		expect(item?.event).toEqual(result(2, "a", CUT));
		expect(item?.cut).toEqual([
			{ path: "result.preview", bytes: LONG.length },
		]);
		const full = await pl.api<{ event: CanonicalEvent }>(
			`${threadPath(id)}/window/event?gen=0&key=main%3A2`,
		);
		expect(full.event).toEqual(result(2, "a", LONG));
	});

	it("leaves out a rewound event and a row that is not JSON, long or short", async () => {
		const id = await make("Holes", [asked(0, "Look")]);
		await store(id, asked(1, "rewound"));
		await store(id, asked(2, "broken"), `{"kind":"tool_result",${LONG}`);
		await store(id, asked(3, "broken"), "{");
		await store(id, asked(4, "Again"));
		const prisma = await pl.prisma();
		await prisma.threadEvent.updateMany({
			where: { threadId: id, seq: 1 },
			data: { foldedBy: "rewind-1" },
		});
		const open = await pl.api<OpenThread>(`${threadPath(id)}/window`);
		expect(open.page.items.map((i) => i.key)).toEqual(["main:0", "main:4"]);
		expect(open.index.total).toBe(2);
	});

	it("stops showing an event rewound after the thread was read, though its place is known", async () => {
		const id = await make("Rewound later", [asked(0, "Look"), asked(1, "Undo me")]);
		await pl.api<ThreadIndex>(`${threadPath(id)}/window/index`);
		const prisma = await pl.prisma();
		await prisma.threadEvent.updateMany({
			where: { threadId: id, seq: 1 },
			data: { foldedBy: "rewind-1" },
		});
		const open = await pl.api<OpenThread>(`${threadPath(id)}/window`);
		expect(open.page.items.map((i) => i.key)).toEqual(["main:0"]);
	});
});

describe("Reading what a listed thread asks", () => {
	it("reads the waiting thread's asks once a refresh, and names the one still open", async () => {
		const ASK = {
			first: "a5c00000-0000-4000-8000-000000000001",
			second: "a5c00000-0000-4000-8000-000000000002",
			third: "a5c00000-0000-4000-8000-000000000004",
			quoted: "a5c00000-0000-4000-8000-000000000003",
		};
		const ask = (seq: number, askId: keyof typeof ASK): CanonicalEvent => ({
			kind: "permission_ask",
			...base(seq),
			askId: ASK[askId],
			title: `Run ${askId}`,
			detail: "ls",
			toolKind: "execute",
			options: [],
		});
		// Answered asks on both sides of the open one, so a lost answer names another.
		const id = await make("Waiting", [
			asked(0, "Look"),
			ask(1, "first"),
			{ kind: "permission_answer", ...base(2), askId: ASK.first, outcome: "allowed" },
			ask(3, "second"),
			ask(4, "third"),
			{ kind: "permission_answer", ...base(5), askId: ASK.third, outcome: "allowed" },
			result(6, "a", JSON.stringify(ask(7, "quoted"))),
		]);
		const prisma = await pl.prisma();
		await prisma.thread.update({
			where: { id },
			data: { status: "running", awaitingApprovalAt: new Date() },
		});
		let feed: ThreadFeed | undefined;
		const reads = await eventReads(async () => {
			feed = await pl.api<ThreadFeed>(`/threads/feed?id=${id}`);
		});
		const row = feed?.units[0]?.threads[0];
		expect(row).toMatchObject({
			id,
			waitingAsk: { kind: "permission", title: "Run second" },
			state: { status: "approval" },
		});
		const bySeq =
			"SEARCH main.thread_events USING INDEX thread_events_threadId_seq_idx (threadId=?)";
		expect(reads).toEqual([
			"SCAN i VIRTUAL TABLE INDEX 1:", // when it was last active
			"SEARCH e USING INDEX sqlite_autoindex_thread_events_1 (id=?)",
			byOrdinal("thread_events", "threadId=?"),
			bySeq, // its asks, for the status and the row alike
			bySeq, // its latest text
		]);
	});
});

describe("Reading when each listed thread was last active", () => {
	const listed = async (ids: string[]) => {
		// Imported late: it reads the config, which the scenario sets at boot.
		const { sectionThreads } = await import(
			"../../src/threads/thread-status.service.js"
		);
		const prisma = await pl.prisma();
		const rows = await prisma.thread.findMany({ where: { id: { in: ids } } });
		const read = await sectionThreads(prisma, undefined, rows, new Date(), 7);
		return new Map(read.map((r) => [r.id, r.lastActivityAt]));
	};

	it("takes one index step a thread, not a read of its events", async () => {
		const id = await make("Listed", [asked(0, "Look"), asked(1, "Again")]);
		expect(await eventReads(() => listed([id]))).toEqual([
			"SCAN i VIRTUAL TABLE INDEX 1:", // the ids asked for
			"SEARCH e USING INDEX sqlite_autoindex_thread_events_1 (id=?)",
			byOrdinal("thread_events", "threadId=?"),
		]);
	});

	it("moves with an event stored later, and is a thread's creation when it has none", async () => {
		const [busy, empty] = [await make("Busy", [asked(0, "Look")]), await make("Empty")];
		const prisma = await pl.prisma();
		const later = new Date(Date.now() + 60_000);
		await prisma.threadEvent.create({
			data: {
				threadId: busy,
				seq: 1,
				branchId: "main",
				event: JSON.stringify(asked(1, "Late")),
				createdAt: later,
			},
		});
		const { createdAt } = await prisma.thread.findUniqueOrThrow({
			where: { id: empty },
		});
		expect(await listed([busy, empty])).toEqual(
			new Map([
				[busy, later],
				[empty, createdAt],
			]),
		);
	});
});
