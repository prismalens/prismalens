// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, ThreadLinks } from "@prismalens/contracts";
import {
	executeTool,
	resolveCall,
	resultValue,
	runView,
	servedTo,
} from "@prismalens/integrations/harness";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { ASKS_PORT } from "../../src/modules/asks/asks.contract.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { type ToolAnswer, toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/contracts/thread-paths";

vi.setConfig({ testTimeout: 56_000 }); // slowest test 18504 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
const finished = (s: string) => ["completed", "failed", "cancelled"].includes(s);

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const rows = await (await pl.prisma()).investigationEvent.findMany({
		where: { investigationId: id },
		orderBy: [{ seq: "asc" }, { branchId: "asc" }],
	});
	return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

async function setTree(agentsStartThreads: "ask" | "allow" | "never", pairPerDay = 20) {
	const value = JSON.stringify({ agentsStartThreads, children: 4, perTree: 10, pairPerDay });
	await (await pl.prisma()).setting.upsert({
		where: { key: "threads.tree" },
		create: { key: "threads.tree", value },
		update: { value },
	});
}

const heard = async (id: string) =>
	(await eventsOf(id)).flatMap((e) => (e.kind === "operator_message" && e.origin?.kind === "child" ? [e] : []));

/** Where each report to `id` is, so a timeout names the hop that lost it: the start, the send, the queue or the reopen. */
async function reportsTo(id: string) {
	const db = await pl.prisma();
	const run = { id: true, status: true, error: true, lastTurnOutcome: true, cutCause: true, stopRequestedAt: true } as const;
	const job = (of: string) => db.job.findUnique({ where: { investigationId: of }, select: { status: true, attempts: true, lastError: true } });
	const started = await db.investigation.findMany({ where: { parentId: id }, select: run });
	return {
		heard: await heard(id),
		starter: { ...(await db.investigation.findUnique({ where: { id }, select: run })), job: await job(id) },
		messages: await db.threadMessage.findMany({ where: { toId: id }, select: { id: true, fromId: true, state: true, createdAt: true, deliveredAt: true } }),
		started: await Promise.all(
			started.map(async (t) => ({ ...t, job: await job(t.id), said: (await eventsOf(t.id)).flatMap((e) => (e.kind === "agent_step" ? [e.text] : [])) })),
		),
	};
}

let root = "";

beforeAll(async () => {
	await pl.boot();
	await setTree("allow");
	const started = await pl.api<{ investigationId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "fake-session:tree-parent Why is the db pool exhausted?" },
	});
	root = started.investigationId;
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

	it("Then the starter's transcript shows each start, and a started thread that reported by message sends no result", async () => {
		const kinds = (await eventsOf(root)).map((e) => e.kind);
		expect(kinds.filter((k) => k === "thread_started")).toHaveLength(2);
		const db = await pl.prisma();
		const started = await eventually(
			() => db.investigation.findMany({ where: { parentId: root }, select: { status: true, report: true } }),
			(rows) => rows.every((r) => r.status === "completed"),
			"both started threads to finish",
			30_000,
		);
		expect(started.map((r) => r.report)).toEqual(["on_end", "on_end"]);
		const { ThreadTreeService } = await import("../../src/modules/thread-tree/thread-tree.service.js");
		const tree = pl.resolve<InstanceType<typeof ThreadTreeService>>(ThreadTreeService);
		await tree?.tick();
		await tree?.tick();
		expect(await db.threadMessage.count({ where: { toId: root, type: "result" } })).toBe(0);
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
		const row = await (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id: child } });
		expect(row).toMatchObject({ parentId: root, rootId: root, depth: 1, role: null, repositoryId: null });
		const g = await pl.gateway();
		const view = runView(servedTo(g.tools, { subject: "none", tree: true }), { search: true });
		expect(view.direct.map((t) => t.name)).toEqual(expect.arrayContaining(["pl_thread_start", "pl_thread_send", "pl_thread_cancel"]));
		expect([...view.direct, ...view.deferred].map((t) => t.name)).not.toEqual(expect.arrayContaining(["pl_thread_wait"]));
		// pl_thread_list is found and run through search: `startedBy: me` lists the starter's two threads.
		const call = resolveCall(view, "pl_tools_call", { name: "pl_thread_list", arguments: { startedBy: "me" } });
		expect(call?.tool.name).toBe("pl_thread_list");
		const listed = resultValue((await executeTool(call?.tool as never, call?.args, { runId: root, signal: new AbortController().signal })).output);
		expect(listed.threads.map((t: { link: string }) => t.link).sort()).toEqual(links.started.map((l) => l.link).sort());
		const starter = resultValue((await executeTool(call?.tool as never, { startedBy: "starter", limit: 10 }, { runId: child, signal: new AbortController().signal })).output);
		expect(starter.threads.map((t: { id: string }) => t.id)).toEqual([root]);
		// An act tool is never reached through search.
		expect(resolveCall(view, "pl_tools_call", { name: "pl_thread_start", arguments: {} })?.tool.name).toBe("pl_tools_call");
	});

	it("Then the starter reads a started thread's steps page by page, though it has no subject", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const g = await pl.gateway();
		const read = g.tools.find((t) => t.name === "pl_thread_read");
		const r = (await read?.run(read.input.parse({ threadId: links.started[0]?.id, afterSeq: -1, limit: 5 }), {
			runId: root,
			signal: new AbortController().signal,
		})) as { value: { page: { steps: { text: string }[] } } };
		expect(r.value.page.steps.map((s) => s.text).join("")).toContain("The pool is exhausted");
	});

	it("Given two threads messaging in a loop, Then the pair cap holds the rest unread, wakes nothing, and both show it", async () => {
		await setTree("allow", 4);
		const { investigationId: looper } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "fake-session:message-loop Check the cache" },
		});
		const db = await pl.prisma();
		const peer = await eventually(
			() => db.investigation.findFirst({ where: { parentId: looper } }),
			(p) => !!p,
			"the peer to start",
			30_000,
		);
		const held = await eventually(
			() => db.threadMessage.findMany({ where: { state: "held", OR: [{ fromId: looper }, { fromId: peer?.id }] } }),
			(m) => m.length >= 1,
			"a message held at the pair cap",
			90_000,
		);
		expect(await db.threadMessage.count({ where: { state: { not: "held" }, OR: [{ fromId: looper }, { fromId: peer?.id }] } })).toBe(4);
		const [first] = held;
		const notice = (id: string) =>
			eventsOf(id).then((es) => es.filter((e) => e.kind === "thread_message" && e.held === true));
		// The held row lands before either end's notice, so each is read once it is written.
		const directions = (id: string) => notice(id).then((es) => es.map((e) => (e as { direction: string }).direction));
		expect(await eventually(() => directions(first?.fromId as string), (d) => d.includes("sent"), "the sender's held notice", 10_000)).toContain("sent");
		expect(await eventually(() => directions(first?.toId as string), (d) => d.includes("received"), "the receiver's held notice", 10_000)).toContain("received");
		// Nothing more is delivered once both have gone quiet.
		await eventually(
			async () => [(await pl.investigation(looper)).status, (await pl.investigation(peer?.id as string)).status],
			(s) => s.every(finished),
			"both to go quiet",
			60_000,
		);
		expect(await db.threadMessage.count({ where: { state: "delivered", OR: [{ fromId: looper }, { fromId: peer?.id }] } })).toBe(4);
		await setTree("allow");
	}, 150_000);

	it("Given Never, Then a new run's view offers no start, message or stop tools", async () => {
		await setTree("never");
		const g = await pl.gateway();
		const lease = await g.lease(root, "prismalens-tree", undefined, undefined, { subject: "none" });
		expect(lease?.tools).not.toContain("pl_thread_start");
		expect(lease?.tools).not.toContain("pl_thread_send");
		expect(lease?.tools).not.toContain("pl_thread_cancel");
		expect(lease?.tools).toContain("pl_thread_read");
		g.revoke(root);
		await setTree("allow");
	});

	it("Given Ask each time, Then a start's host-only card outlives the caller's turn, and a later approval starts the thread and reopens the caller", async () => {
		expect(pl.resolve(ASKS_PORT)).toBeDefined();
		await setTree("ask");
		const hold = `tree-ask-${randomUUID()}`;
		const { investigationId: asker } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:tree-ask ${hold}` },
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
		expect(opened).toMatchObject({ ask: { requiresHost: true, source: { kind: "tool", tool: "pl_thread_start", requestId: "ask-cache" } } });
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
		expect((await db.investigation.findUniqueOrThrow({ where: { id: made } })).parentId).toBe(asker);
		// The ended caller is reopened with the outcome.
		await eventually(
			() => eventsOf(asker),
			(all) =>
				all.some(
					(e) =>
						e.kind === "operator_message" &&
						e.origin?.kind === "system" &&
						e.text.includes('pl_thread_start call (requestId "ask-cache") was approved'),
				),
			"the outcome delivered to the reopened caller",
			60_000,
		);
		await setTree("allow");
	}, 120_000);
});

describe("A report its receiver's turn ended without reading", () => {
	it("Given a starter whose turn fails with a report queued, Then the starter is reopened and reads that report once", async () => {
		await setTree("allow");
		const hold = `unread-${randomUUID()}`;
		const { investigationId: starter } = await pl.api<{ investigationId: string }>("/threads", {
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
			await db.investigation.create({
				data: { kind: "chat", status: "completed", title: "Check the queue", harness: "claude-code", lastTurnOutcome: "answered", parentId: starter },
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

describe("Two calls that arrive together at one below a cap", () => {
	// No dispatch: a started or woken thread stays queued, so only the two calls change the counts.
	beforeAll(async () => {
		(await pl.admission()).drain();
	});

	afterAll(async () => {
		await setTree("allow");
		(await pl.admission()).restore();
	});

	async function caps(over: Record<string, number>) {
		const value = JSON.stringify({ agentsStartThreads: "allow", children: 20, perTree: 50, pairPerDay: 1000, turnsPerDay: 10_000, ...over });
		await (await pl.prisma()).setting.update({ where: { key: "threads.tree" }, data: { value } });
	}

	async function thread(title: string, data: { parentId?: string; status?: string } = {}) {
		return (
			await (await pl.prisma()).investigation.create({
				data: { kind: "chat", status: "completed", title, harness: "claude-code", lastTurnOutcome: "answered", ...data },
			})
		).id;
	}

	/** A sender with its own two receivers, both linked to it as threads it started. */
	async function trio() {
		const from = await thread("race sender");
		// Running receivers: a send stays queued for them and reopens nothing.
		const a = await thread("race receiver a", { parentId: from, status: "running" });
		const b = await thread("race receiver b", { parentId: from, status: "running" });
		return { from, a, b, call: await toolClient(pl, from) };
	}

	const send = (to: string, requestId: string) => ({ to, text: `note ${requestId}`, mode: "queue", requestId });
	const startArgs = (requestId: string) => ({ title: requestId, brief: "Check the cache settings for this service.", workspace: { kind: "same_project_fresh" }, requestId });

	/** What the daily cap counts: agent starts, and messages and results neither held nor a stop notice, in 24 hours. */
	async function usedToday() {
		const db = await pl.prisma();
		const since = new Date(Date.now() - 24 * 60 * 60_000);
		const starts = await db.investigation.count({
			where: { parentId: { not: null }, createdAt: { gte: since }, OR: [{ role: null }, { role: { notIn: ["fork", "side_question"] } }] },
		});
		const messages = await db.threadMessage.count({ where: { createdAt: { gte: since }, state: { not: "held" }, type: { not: "notice" } } });
		return starts + messages;
	}

	/** Fills the day with old-news rows until exactly one more turn fits, and sets that cap. */
	async function oneTurnLeft() {
		const filler = await thread("race filler");
		const peer = await thread("race filler peer");
		const db = await pl.prisma();
		do {
			await db.threadMessage.create({
				data: { rootId: filler, fromId: filler, toId: peer, type: "message", text: "filler", mode: "queue", state: "delivered", requestId: randomUUID() },
			});
		} while ((await usedToday()) < 9);
		const limit = (await usedToday()) + 1;
		await caps({ turnsPerDay: limit });
		return limit;
	}

	const dailyRefusal = (limit: number) => ({
		error: "limit_reached",
		message: `Agents have started or messaged ${limit} threads in the last 24 hours, the daily cap.`,
		next: "Finish with what you have; the cap is Settings → Agent-started threads → A day.",
	});

	const split = (answers: ToolAnswer[]) => ({
		admitted: answers.filter((x) => !x.isError),
		refused: answers.filter((x) => x.isError),
	});

	/** What a sender's messages were stored as, by request. */
	const stored = async (fromId: string) =>
		(await pl.prisma()).threadMessage.findMany({
			where: { fromId },
			orderBy: { requestId: "asc" },
			select: { toId: true, text: true, mode: true, requestId: true, state: true },
		});
	const asStored = (to: string, requestId: string, state: string) => ({ toId: to, text: `note ${requestId}`, mode: "queue", requestId, state });

	/** A started thread holds the start's title, its first letter raised, and its job the brief after the line naming its starter. */
	async function expectStarted(id: string, parentId: string, title: string) {
		const db = await pl.prisma();
		expect(await db.investigation.findUniqueOrThrow({ where: { id }, select: { title: true, parentId: true } })).toEqual({ title, parentId });
		const job = JSON.parse((await db.job.findUniqueOrThrow({ where: { investigationId: id } })).payload) as { chat: { text: string } };
		expect(job.chat.text.split("\n\n")[1]).toBe("Check the cache settings for this service.");
	}

	it("pair cap: of two sends at one below it, one is queued and the other is held", async () => {
		await caps({ pairPerDay: 2 });
		const { from, a, call } = await trio();
		expect((await call("pl_thread_send", send(a, "pair-0"))).value.status).toBe("queued");
		const answers = await Promise.all([call("pl_thread_send", send(a, "pair-1")), call("pl_thread_send", send(a, "pair-2"))]);
		expect(answers.map((x) => x.value.status).sort()).toEqual(["held", "queued"]);
		expect(answers.find((x) => x.value.status === "held")?.value.note).toMatch(/have sent each other 2 messages in 24 hours, the cap\./);
		expect(await stored(from)).toEqual([
			asStored(a, "pair-0", "queued"),
			asStored(a, "pair-1", answers[0]?.value.status as string),
			asStored(a, "pair-2", answers[1]?.value.status as string),
		]);
	});

	it("daily cap: of two sends at one below it, one is admitted and the other refused", async () => {
		const { from, a, b, call } = await trio();
		const limit = await oneTurnLeft();
		const answers = await Promise.all([call("pl_thread_send", send(a, "day-a")), call("pl_thread_send", send(b, "day-b"))]);
		const { admitted, refused } = split(answers);
		expect(admitted).toHaveLength(1);
		expect(refused.map((x) => x.value)).toEqual([dailyRefusal(limit)]);
		expect(await stored(from)).toEqual([answers[0]?.isError ? asStored(b, "day-b", "queued") : asStored(a, "day-a", "queued")]);
		expect(await usedToday()).toBe(limit);
	});

	it("daily cap: of a start and a send at one below it, exactly one is admitted", async () => {
		const { from, a, call } = await trio();
		const limit = await oneTurnLeft();
		// The overlap, made certain: the start, already past its cap check, reads its subject and goes on to
		// write its thread only once the send has answered (or after 2 s, when the send waits for the start).
		const delegate = (await pl.prisma()).investigation;
		const { findUniqueOrThrow } = delegate;
		let release = () => {};
		const sent = new Promise<void>((resolve) => {
			release = resolve;
		});
		let reached = () => {};
		const atWrite = new Promise<void>((resolve) => {
			reached = resolve;
		});
		delegate.findUniqueOrThrow = (async (args: { where: { id?: string }; select?: { accessLevel?: boolean } }) => {
			const row = await findUniqueOrThrow.call(delegate, args as never);
			if (args.where.id === from && args.select?.accessLevel) {
				reached();
				await Promise.race([sent, new Promise((r) => setTimeout(r, 2_000))]);
			}
			return row;
		}) as unknown as typeof findUniqueOrThrow;
		let answers: ToolAnswer[];
		try {
			const starting = call("pl_thread_start", startArgs("day-start"));
			// A start refused before its write never reaches the hold.
			await Promise.race([atWrite, starting]);
			const sending = call("pl_thread_send", send(a, "day-send")).finally(release);
			answers = await Promise.all([starting, sending]);
		} finally {
			Object.assign(delegate, { findUniqueOrThrow });
		}
		const { admitted, refused } = split(answers);
		expect(admitted).toHaveLength(1);
		expect(refused.map((x) => x.value)).toEqual([dailyRefusal(limit)]);
		// The start is held until the send has answered, so the send takes the last turn.
		expect(answers[0]?.isError).toBe(true);
		expect(await stored(from)).toEqual([asStored(a, "day-send", "queued")]);
		// Only its two receivers: the refused start left no thread behind.
		expect(await (await pl.prisma()).investigation.count({ where: { parentId: from } })).toBe(2);
		expect(await usedToday()).toBe(limit);
	});

	it("duplicate requestId: two identical sends that fill the daily cap store one row and both get its id", async () => {
		const { from, a, call } = await trio();
		const limit = await oneTurnLeft();
		// The overlap, made certain: the second call counts the day only once the first call's row is written
		// (or after 2 s, for a send that counts and writes without this delegate).
		const delegate = (await pl.prisma()).threadMessage;
		const { count, create } = delegate;
		let written = () => {};
		const firstRow = new Promise<void>((resolve) => {
			written = resolve;
			setTimeout(resolve, 2_000);
		});
		let dayCounts = 0;
		delegate.count = (async (args: { where?: { state?: unknown } }) => {
			if (args?.where?.state && ++dayCounts === 2) await firstRow;
			return count.call(delegate, args as never);
		}) as unknown as typeof count;
		delegate.create = (async (args: never) => {
			const row = await create.call(delegate, args);
			written();
			return row;
		}) as unknown as typeof create;
		let answers: ToolAnswer[];
		try {
			answers = await Promise.all([call("pl_thread_send", send(a, "twice")), call("pl_thread_send", send(a, "twice"))]);
		} finally {
			Object.assign(delegate, { count, create });
		}
		const rows = await (await pl.prisma()).threadMessage.findMany({ where: { fromId: from } });
		expect(rows).toHaveLength(1);
		expect(await stored(from)).toEqual([asStored(a, "twice", "queued")]);
		expect(await usedToday()).toBe(limit);
		expect(answers.map((x) => ({ isError: x.isError, messageId: x.value.messageId }))).toEqual([
			{ isError: false, messageId: rows[0]?.id },
			{ isError: false, messageId: rows[0]?.id },
		]);
	});

	it("children cap: of two starts at one below it, one starts and the other is refused", async () => {
		await caps({ children: 2 });
		const from = await thread("race starter");
		await thread("already running", { parentId: from, status: "running" });
		const call = await toolClient(pl, from);
		const answers = await Promise.all([call("pl_thread_start", startArgs("child-1")), call("pl_thread_start", startArgs("child-2"))]);
		const { admitted, refused } = split(answers);
		expect(admitted).toHaveLength(1);
		expect(refused.map((x) => x.value)).toEqual([
			{
				error: "limit_reached",
				message: "This thread already has 2 running threads it started, the cap.",
				next: "Wait for one to finish or cancel one; the cap is Settings → Agent-started threads → At once per starter.",
			},
		]);
		expect(await (await pl.prisma()).investigation.count({ where: { parentId: from } })).toBe(2);
		await expectStarted(admitted[0]?.value.id as string, from, answers[0]?.isError ? "Child-2" : "Child-1");
	});
});

describe("Reading a thread's sub-agents a page at a time", () => {
	type Page = { subagents: { sessionId: string; parentSessionId: string | null; children: number }[]; total: number; next: string | null };
	const get = (path: string) => pl.fetchRaw(`${threadPath(root)}/subagents${path}`);
	const pad = (i: number) => `p${String(i).padStart(2, "0")}`;

	const row = (sessionId: string, at: number, parentSessionId: string | null) => ({
		investigationId: root,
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
