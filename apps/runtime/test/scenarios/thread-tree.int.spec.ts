// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, ThreadLinks } from "@prismalens/wire";
import {
	executeTool,
	resolveCall,
	resultValue,
	runView,
	servedTo,
} from "../../src/integrations/harness/index.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { AsksService } from "../../src/threads/asks/asks.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 56_000 }); // slowest test 18504 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
const finished = (s: string) => ["completed", "failed", "cancelled"].includes(s);

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const rows = await (await pl.prisma()).threadEvent.findMany({
		where: { threadId: id },
		orderBy: [{ seq: "asc" }, { branchId: "asc" }],
	});
	return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

const heard = async (id: string) =>
	(await eventsOf(id)).flatMap((e) => (e.kind === "operator_message" && e.origin?.kind === "child" ? [e] : []));

/** Where each report to `id` is, so a timeout names the hop that lost it: the start, the send, the queue or the reopen. */
async function reportsTo(id: string) {
	const db = await pl.prisma();
	const run = { id: true, status: true, error: true, lastTurnOutcome: true, cutCause: true, stopRequestedAt: true } as const;
	const job = (of: string) => db.job.findUnique({ where: { threadId: of }, select: { status: true, attempts: true, lastError: true } });
	const started = await db.thread.findMany({ where: { parentId: id }, select: run });
	return {
		heard: await heard(id),
		starter: { ...(await db.thread.findUnique({ where: { id }, select: run })), job: await job(id) },
		messages: await db.threadMessage.findMany({ where: { toId: id }, select: { id: true, fromId: true, state: true, createdAt: true, deliveredAt: true } }),
		started: await Promise.all(
			started.map(async (t) => ({ ...t, job: await job(t.id), said: (await eventsOf(t.id)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])) })),
		),
	};
}

let root = "";

beforeAll(async () => {
	await pl.boot();
	const started = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "fake-session:tree-parent Why is the db pool exhausted?", accessLevel: "full-access" },
	});
	root = started.threadId;
	// Both started threads report back, and the starter reopens for each message.
	await eventually(
		() => reportsTo(root),
		(r) => r.heard.length >= 2,
		"both reports to reach the starter",
		90_000,
	);
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

describe("Threads that start threads are siblings (#1101 cat 10)", () => {
	it("Given a thread that starts two, Then its links list both flat, and each names it as its starter", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		expect(links.chainId).toBe(root);
		expect(links.started.map((l) => l.title)).toEqual(["Check the database pool", "Check the api retries"]);
		for (const l of links.started) {
			expect(l.link).toBe(`/threads/${l.id}`);
			expect((await pl.api<ThreadLinks>(`/threads/${l.id}/links`)).startedBy).toMatchObject({ id: root, via: "agent" });
		}
	});

	it("Then a started thread waiting on a question reads Question in its starter's links, as its list row does, never Done (cea3a5938)", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const asking = links.started[0]?.id as string;
		const askId = randomUUID();
		await (await pl.prisma()).toolAsk.create({
			data: {
				askId,
				threadId: asking,
				status: "open",
				openedAt: new Date(),
				ask: JSON.stringify({
					askId,
					threadId: asking,
					kind: "question",
					title: "Which pool?",
					openedAt: new Date().toISOString(),
					source: { kind: "tool", tool: "pl_ask_user", requestId: "q-1" },
					requiresHost: false,
					questions: [
						{ id: "q", prompt: "Which pool?", multiSelect: false, allowOther: false, options: [{ id: "a", label: "Primary" }, { id: "b", label: "Replica" }] },
					],
				}),
			},
		});
		const after = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const row = after.started.find((l) => l.id === asking);
		expect(row?.status).toBe("question");
		const statuses = await pl.api<{ statuses: Record<string, { status: string }> }>("/threads/statuses", {
			method: "POST",
			body: { ids: [asking] },
		});
		expect(statuses.statuses[asking]?.status).toBe(row?.status);
		await (await pl.prisma()).toolAsk.delete({ where: { askId } });
	});

	it("Then the starter's transcript shows each start, and no finish is sent back by itself", async () => {
		const kinds = (await eventsOf(root)).map((e) => e.kind);
		expect(kinds.filter((k) => k === "thread_started")).toHaveLength(2);
		expect(await (await pl.prisma()).threadMessage.count({ where: { type: "result" } })).toBe(0);
	});

	it("Then the starter is reopened for each report, which names its sender and link", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const reports = await heard(root);
		for (const l of links.started)
			expect(reports.filter((e) => e.origin?.id === l.id).map((e) => [e.origin, e.text])).toEqual([
				[{ kind: "child", id: l.id, name: l.title, link: l.link }, "The pool has 10 connections and all are busy."],
			]);
	});

	it("Then each report is recorded on the sender's side with the starter's title", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		for (const l of links.started)
			expect((await eventsOf(l.id)).find((e) => e.kind === "thread_message")).toMatchObject({
				direction: "sent",
				peerLink: `/threads/${root}`,
				type: "message",
			});
		const messages = await (await pl.prisma()).threadMessage.findMany({ where: { toId: root } });
		expect(messages.map((m) => m.fromId).sort()).toEqual(links.started.map((l) => l.id).sort());
	});

	it("Then the started threads inherit the starter's no-subject, and a linked thread's tools reach its links", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const child = links.started[0]?.id as string;
		const row = await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id: child } });
		expect(row).toMatchObject({ parentId: root, rootId: root, depth: 1, role: null, repositoryId: null });
		const g = await pl.gateway();
		const view = runView(servedTo(g.tools, { subject: "none", tree: true }), { search: true });
		expect(view.direct.map((t) => t.name)).toEqual(expect.arrayContaining(["pl_thread_start", "pl_thread_send", "pl_thread_stop", "pl_thread_wait"]));
		// pl_thread_list is found and run through search: `startedBy: me` lists the starter's two threads.
		const call = resolveCall(view, "pl_tools_call", { name: "pl_thread_list", arguments: { startedBy: "me" } });
		expect(call?.tool.name).toBe("pl_thread_list");
		const said = async (tool: string, args: object, runId: string) => {
			const found = resolveCall(view, "pl_tools_call", { name: tool, arguments: args });
			return (await executeTool(found?.tool as never, found?.args, { runId, signal: new AbortController().signal })).output;
		};
		const linksIn = (text: string) => [...text.matchAll(/ · (\/threads\/[0-9a-f-]{36})/g)].map((m) => m[1]);
		expect(linksIn(await said("pl_thread_list", { startedBy: "me", settled: true }, root)).sort()).toEqual(links.started.map((l) => l.link).sort());
		expect(linksIn(await said("pl_thread_read", { thread: "starter" }, child))).toEqual([`/threads/${root}`]);
		// An act tool is never reached through search.
		expect(resolveCall(view, "pl_tools_call", { name: "pl_thread_start", arguments: {} })?.tool.name).toBe("pl_tools_call");
	});

	it("Then the starter reads what a started thread said, though it has no subject", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const g = await pl.gateway();
		const read = g.tools.find((t) => t.name === "pl_thread_read");
		const out = await executeTool(read as never, { thread: links.started[0]?.id, view: "messages" }, { runId: root, signal: new AbortController().signal });
		expect(out.output).toContain("The pool is exhausted");
	});

	it("Given a Supervised caller, Then a start's card outlives the caller's turn, and a later approval starts the thread and reopens the caller", async () => {
		expect(pl.resolve(AsksService)).toBeDefined();
		const hold = `tree-ask-${randomUUID()}`;
		const { threadId: asker } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:tree-ask ${hold}`, accessLevel: "supervised" },
		});
		const db = await pl.prisma();
		const action = await eventually(
			() => db.pendingAction.findFirst({ where: { callerId: asker } }),
			(a) => !!a?.askId,
			"the start's card to open",
			60_000,
		);
		expect(action?.state).toBe("pending");
		// The caller's turn ends with the card still open.
		await eventually(
			() => pl.api<{ status: string }>(`${threadPath(asker)}`),
			(i) => finished(i.status),
			"the caller's turn to end",
			60_000,
		);
		expect((await db.pendingAction.findUniqueOrThrow({ where: { id: action?.id } })).state).toBe("pending");
		const opened = await eventually(
			async () => (await eventsOf(asker)).find((e) => e.kind === "ask_opened"),
			(e) => !!e,
			"the card recorded on the caller",
			30_000,
		);
		expect(opened).toMatchObject({ ask: { requiresHost: false, source: { kind: "tool", tool: "pl_thread_start", requestId: "ask-cache" } } });
		await pl.api(`${threadPath(asker)}/asks/${action?.askId}`, {
			method: "POST",
			body: { askId: action?.askId, answer: { kind: "permission", decision: "approve" } },
		});
		const done = await eventually(
			() => db.pendingAction.findFirstOrThrow({ where: { id: action?.id } }),
			(a) => a.state === "done",
			"the approved start to run",
			30_000,
		);
		const made = JSON.parse(done.result as string).id as string;
		expect((await db.thread.findUniqueOrThrow({ where: { id: made } })).parentId).toBe(asker);
		// The ended caller is reopened with the outcome.
		await eventually(
			() => eventsOf(asker),
			(all) =>
				all.some(
					(e) =>
						e.kind === "operator_message" &&
						e.origin?.kind === "system" &&
						e.text.includes("pl_thread_start call was approved"),
				),
			"the outcome delivered to the reopened caller",
			60_000,
		);
	}, 120_000);
});

describe("A report its receiver's turn ended without reading", () => {
	it("Given a starter whose turn fails with a report queued, Then the starter is reopened and reads that report once", async () => {
		const hold = `unread-${randomUUID()}`;
		const { threadId: starter } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:report-unread ${hold}` },
		});
		const db = await pl.prisma();
		await eventually(
			async () => (await eventsOf(starter)).some((e) => e.kind === "turn_input"),
			(prompted) => prompted,
			"the starter's turn to begin",
			60_000,
		);
		const reporter = (
			await db.thread.create({
				data: { status: "completed", title: "Check the queue", harness: "claude-code", lastTurnOutcome: "answered", parentId: starter, accessLevel: "full-access" },
			})
		).id;
		const call = await toolClient(pl, reporter);
		const answer = await call("pl_thread_send", { to: "starter", text: "The queue is empty.", mode: "queue", requestId: "unread" });
		expect(answer.isError).toBe(false);
		const id = answer.value.messageId as string;
		// The turn took it into its queue; it ends in an error before its next pause.
		releaseRun(hold, pl.fakeState);
		const reads = async () =>
			(await eventsOf(starter)).flatMap((e) =>
				(e.kind === "operator_message" || e.kind === "message_received") && JSON.stringify(e).includes(id)
					? [e.kind === "operator_message" ? `message delivered: ${e.delivered}` : "received"]
					: [],
			);
		await eventually(reads, (r) => r.includes("received"), "the starter's agent to receive the report", 30_000);
		expect(await reads()).toEqual(["message delivered: false", "message delivered: true", "received"]);
		expect((await db.threadMessage.findUniqueOrThrow({ where: { id } })).state).toBe("delivered");
	});
});

describe("Two identical sends that arrive together", () => {
	// No dispatch: the woken receiver stays as it is, so only the two calls write.
	beforeAll(async () => {
		(await pl.admission()).drain();
	});

	afterAll(async () => {
		(await pl.admission()).restore();
	});

	async function thread(title: string, data: { parentId?: string; status?: string; accessLevel?: string }) {
		return (
			await (await pl.prisma()).thread.create({
				data: { status: "completed", title, harness: "claude-code", lastTurnOutcome: "answered", ...data },
			})
		).id;
	}

	it("store one row, and both get its id", async () => {
		const from = await thread("race sender", { accessLevel: "full-access" });
		const to = await thread("race receiver", { parentId: from, status: "running" });
		const call = await toolClient(pl, from);
		const args = { to, text: "note twice", mode: "queue", requestId: "twice" };
		const answers = await Promise.all([call("pl_thread_send", args), call("pl_thread_send", args)]);
		const rows = await (await pl.prisma()).threadMessage.findMany({
			where: { fromId: from },
			select: { id: true, toId: true, text: true, state: true },
		});
		expect(rows).toEqual([{ id: expect.any(String), toId: to, text: "note twice", state: "queued" }]);
		expect(answers.map((x) => [x.isError, x.value.messageId])).toEqual([
			[false, rows[0]?.id],
			[false, rows[0]?.id],
		]);
	});
});

describe("Reading a thread's sub-agents a page at a time", () => {
	type Page = { subagents: { sessionId: string; parentSessionId: string | null; children: number }[]; total: number; next: string | null };
	const get = (path: string) => pl.fetchRaw(`${threadPath(root)}/subagents${path}`);
	const pad = (i: number) => `p${String(i).padStart(2, "0")}`;

	const row = (sessionId: string, at: number, parentSessionId: string | null) => ({
		threadId: root,
		sessionId,
		parentSessionId,
		title: sessionId,
		task: "",
		state: "completed",
		startedAt: new Date(Date.UTC(2026, 10, 18, 0, at)),
	});

	beforeAll(async () => {
		const db = await pl.prisma();
		await db.subagentSession.createMany({
			data: [
				...Array.from({ length: 55 }, (_, i) => row(pad(i), i, null)),
				row("n1", 100, "p00"),
				row("n2", 101, "p00"),
				row("g1", 102, "n1"),
			],
		});
	});

	it("Given 55 top-level sub-agents, When no limit is given, Then the newest 50 come back with the total and a next that reads the other 5", async () => {
		const res = await get("");
		expect(res.status).toBe(200);
		const first = (await res.json()) as Page;
		expect(first.subagents.map((a) => a.sessionId)).toEqual(Array.from({ length: 50 }, (_, i) => pad(54 - i)));
		expect([first.total, typeof first.next]).toEqual([55, "string"]);
		expect(first.subagents.at(-1)).toMatchObject({ sessionId: "p05", parentSessionId: null });
		const last = (await (await get(`?before=${encodeURIComponent(first.next ?? "")}`)).json()) as Page;
		expect(last.subagents.map((a) => a.sessionId)).toEqual(["p04", "p03", "p02", "p01", "p00"]);
		expect([last.total, last.next]).toEqual([55, null]);
		expect(last.subagents.at(-1)?.children).toBe(2);
	});

	it("Then limits 1 and 200 are taken, and 0 and 201 are refused with 400", async () => {
		expect(((await (await get("?limit=1")).json()) as Page).subagents.map((a) => a.sessionId)).toEqual(["p54"]);
		const all = await get("?limit=200");
		expect(all.status).toBe(200);
		const page = (await all.json()) as Page;
		expect(page.subagents.map((a) => a.sessionId)).toEqual(Array.from({ length: 55 }, (_, i) => pad(54 - i)));
		expect([page.total, page.next]).toEqual([55, null]);
		expect((await get("?limit=0")).status).toBe(400);
		expect((await get("?limit=201")).status).toBe(400);
	});

	it("Then a parent returns only its direct children, newest first, and an unknown thread is 404", async () => {
		const nested = (await (await get("?parent=p00")).json()) as Page;
		expect(nested.subagents.map((a) => [a.sessionId, a.parentSessionId, a.children])).toEqual([
			["n2", "p00", 0],
			["n1", "p00", 1],
		]);
		expect([nested.total, nested.next]).toEqual([2, null]);
		expect((await pl.fetchRaw(`${threadPath(randomUUID())}/subagents`)).status).toBe(404);
	});

	it("Given ids longer than 200 characters that differ only at the end, Then each comes back whole, pages on as `before` and selects its own children as `parent`", async () => {
		const long = (end: string) => `${"x".repeat(200)}${end}`;
		await (await pl.prisma()).subagentSession.createMany({
			data: [
				row(long("a"), 200, "n2"),
				row(long("b"), 201, "n2"),
				row("of-a", 202, long("a")),
				row("of-b", 203, long("b")),
			],
		});
		const read = async (query: Record<string, string>) => (await (await get(`?${new URLSearchParams(query)}`)).json()) as Page;

		const first = await read({ parent: "n2", limit: "1" });
		expect([first.subagents.map((a) => a.sessionId), first.next]).toEqual([[long("b")], long("b")]);
		const last = await read({ parent: "n2", limit: "1", before: first.next ?? "" });
		expect([last.subagents.map((a) => a.sessionId), last.next]).toEqual([[long("a")], null]);
		const children = await read({ parent: long("a") });
		expect(children.subagents.map((a) => [a.sessionId, a.parentSessionId])).toEqual([["of-a", long("a")]]);
	});
});
