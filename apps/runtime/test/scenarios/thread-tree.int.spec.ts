// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, ThreadLinks } from "@prismalens/wire";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import {
	countThreadMessages,
	countThreads,
	deleteStoredAsk,
	executeThreadTool,
	findPendingAction,
	findStartedThread,
	holdSecondCountUntilFirstSend,
	holdStartBeforeItsWrite,
	leaseThreadTools,
	pauseDispatch,
	readJobPayload,
	readPendingAction,
	readReportTrail,
	readSentMessages,
	readThreadEvents,
	readThreadMessage,
	readThreadMessages,
	readThreadRow,
	readTurnsUsedToday,
	resumeDispatch,
	revokeThreadTools,
	searchableTools,
	storeOpenQuestion,
	storeSubagentRows,
	storeThread,
	storeThreadMessage,
	storeTreeSettings,
} from "./support/helpers-threads.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { type ToolAnswer, toolClient } from "./support/tool-client.js";
import { threadPath } from "@prismalens/wire/thread-paths";

vi.setConfig({ testTimeout: 56_000 }); // slowest test 18504 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
const finished = (s: string) => ["completed", "failed", "cancelled"].includes(s);

const eventsOf = (id: string): Promise<CanonicalEvent[]> => readThreadEvents(pl, id);

async function setTree(agentsStartThreads: "ask" | "allow" | "never", pairPerDay = 20) {
	await storeTreeSettings(pl, { agentsStartThreads, children: 4, perTree: 10, pairPerDay });
}

// A report a turn ended before reading is recorded `delivered: false` and sent again, so only the delivered ones count.
const heard = async (id: string) =>
	(await eventsOf(id)).flatMap((e) => (e.kind === "operator_message" && e.delivered && e.origin?.kind === "child" ? [e] : []));

/** Where each report to `id` is, so a timeout names the hop that lost it: the start, the send, the queue or the reopen. */
async function reportsTo(id: string) {
	return { heard: await heard(id), ...(await readReportTrail(pl, id)) };
}

let root = "";

beforeAll(async () => {
	await pl.boot();
	await setTree("allow");
	const started = await pl.api<{ threadId: string }>("/threads", {
		method: "POST",
		body: { subject: { kind: "none" }, text: "fake-session:tree-parent Why is the db pool exhausted?" },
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
		await storeOpenQuestion(pl, asking, askId, new Date());
		const after = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const row = after.started.find((l) => l.id === asking);
		expect(row?.status).toBe("question");
		const statuses = await pl.api<{ statuses: Record<string, { status: string }> }>("/threads/statuses", {
			method: "POST",
			body: { ids: [asking] },
		});
		expect(statuses.statuses[asking]?.status).toBe(row?.status);
		await deleteStoredAsk(pl, askId);
	});

	it("Then the starter's transcript shows each start, and no finish is sent back by itself", async () => {
		const kinds = (await eventsOf(root)).map((e) => e.kind);
		expect(kinds.filter((k) => k === "thread_started")).toHaveLength(2);
		expect(await countThreadMessages(pl, { type: "result" })).toBe(0);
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
		const messages = await readThreadMessages(pl, { toId: root });
		expect(messages.map((m) => m.fromId).sort()).toEqual(links.started.map((l) => l.id).sort());
	});

	it("Then the started threads inherit the starter's no-subject, and a linked thread's tools reach its links", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const child = links.started[0]?.id as string;
		const row = await readThreadRow(pl, child);
		expect(row).toMatchObject({ parentId: root, rootId: root, depth: 1, role: null, repositoryId: null });
		const view = await searchableTools(pl, { subject: "none", tree: true });
		expect(view.direct).toEqual(expect.arrayContaining(["pl_thread_start", "pl_thread_send", "pl_thread_stop", "pl_thread_wait"]));
		// pl_thread_list is found and run through search: `startedBy: me` lists the starter's two threads.
		const call = view.resolvedName("pl_thread_list", { startedBy: "me" });
		expect(call).toBe("pl_thread_list");
		const said = view.run;
		const linksIn = (text: string) => [...text.matchAll(/ · (\/threads\/[0-9a-f-]{36})/g)].map((m) => m[1]);
		expect(linksIn(await said("pl_thread_list", { startedBy: "me", settled: true }, root)).sort()).toEqual(links.started.map((l) => l.link).sort());
		expect(linksIn(await said("pl_thread_read", { thread: "starter" }, child))).toEqual([`/threads/${root}`]);
		// An act tool is never reached through search.
		expect(view.resolvedName("pl_thread_start", {})).toBe("pl_tools_call");
	});

	it("Then the starter reads what a started thread said, though it has no subject", async () => {
		const links = await pl.api<ThreadLinks>(`/threads/${root}/links`);
		const out = await executeThreadTool(pl, root, "pl_thread_read", { thread: links.started[0]?.id, view: "messages" });
		expect(out.output).toContain("The pool is exhausted");
	});

	it("Given two threads messaging in a loop, Then the pair cap holds the rest unread, wakes nothing, and both show it", async () => {
		await setTree("allow", 4);
		const { threadId: looper } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "fake-session:message-loop Check the cache" },
		});
		const peer = await eventually(
			() => findStartedThread(pl, looper),
			(p) => !!p,
			"the peer to start",
			30_000,
		);
		const held = await eventually(
			() => readThreadMessages(pl, { state: "held", OR: [{ fromId: looper }, { fromId: peer?.id }] }),
			(m) => m.length >= 1,
			"a message held at the pair cap",
			90_000,
		);
		expect(await countThreadMessages(pl, { state: { not: "held" }, OR: [{ fromId: looper }, { fromId: peer?.id }] })).toBe(4);
		const [first] = held;
		const notice = (id: string) =>
			eventsOf(id).then((es) => es.filter((e) => e.kind === "thread_message" && e.held === true));
		// The held row lands before either end's notice, so each is read once it is written.
		const directions = (id: string) => notice(id).then((es) => es.map((e) => (e as { direction: string }).direction));
		expect(await eventually(() => directions(first?.fromId as string), (d) => d.includes("sent"), "the sender's held notice", 10_000)).toContain("sent");
		expect(await eventually(() => directions(first?.toId as string), (d) => d.includes("received"), "the receiver's held notice", 10_000)).toContain("received");
		// Nothing more is delivered once both have gone quiet.
		await eventually(
			async () => [(await pl.thread(looper)).status, (await pl.thread(peer?.id as string)).status],
			(s) => s.every(finished),
			"both to go quiet",
			60_000,
		);
		expect(await countThreadMessages(pl, { state: "delivered", OR: [{ fromId: looper }, { fromId: peer?.id }] })).toBe(4);
		await setTree("allow");
	}, 150_000);

	it("Given Never, Then a new run's view offers no start or message tools, and still stop, wait and read", async () => {
		await setTree("never");
		const lease = await leaseThreadTools(pl, root, "prismalens-tree", undefined, { subject: "none" });
		expect(lease?.tools).not.toContain("pl_thread_start");
		expect(lease?.tools).not.toContain("pl_thread_send");
		expect(lease?.tools).toEqual(expect.arrayContaining(["pl_thread_read", "pl_thread_stop", "pl_thread_wait"]));
		await revokeThreadTools(pl, root);
		await setTree("allow");
	});

	it("Given Ask each time, Then a start's host-only card outlives the caller's turn, and a later approval starts the thread and reopens the caller", async () => {
		await setTree("ask");
		const hold = `tree-ask-${randomUUID()}`;
		const { threadId: asker } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:tree-ask ${hold}` },
		});
		const action = await eventually(
			() => findPendingAction(pl, { callerId: asker }),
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
		expect((await readPendingAction(pl, action?.id as string)).state).toBe("pending");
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
			() => readPendingAction(pl, action?.id as string),
			(a) => a.state === "done",
			"the approved start to run",
			30_000,
		);
		const made = JSON.parse(done.result as string).id as string;
		expect((await readThreadRow(pl, made)).parentId).toBe(asker);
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
	it("Given a starter whose turn fails with a report queued, Then the report waits for the person, and Send now has the starter read it once", async () => {
		await setTree("allow");
		const hold = `unread-${randomUUID()}`;
		const { threadId: starter } = await pl.api<{ threadId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: `fake-session:report-unread ${hold}` },
		});
		await eventually(
			async () => (await eventsOf(starter)).some((e) => e.kind === "turn_input"),
			(prompted) => prompted,
			"the starter's turn to begin",
			60_000,
		);
		const reporter = (
			await storeThread(pl, { status: "completed", title: "Check the queue", harness: "claude-code", lastTurnOutcome: "answered", parentId: starter })
		).id;
		const call = await toolClient(pl, reporter);
		const answer = await call("pl_thread_send", { to: "starter", text: "The queue is empty.", mode: "queue", requestId: "unread" });
		expect(answer.isError).toBe(false);
		const id = answer.value.messageId as string;
		releaseRun(hold, pl.fakeState);
		await eventually(() => pl.api<{ status: string }>(`/threads/${starter}`), (t) => t.status === "failed", "the starter's turn to fail", 30_000);
		type Line = { paused?: { cause: string } | null; messages: { messageId: string }[] };
		const line = await eventually(() => pl.api<Line>(`/threads/${starter}/line`), (l) => !!l.paused, "the failure to hold the queue", 10_000);
		expect(line.messages.map((m) => m.messageId)).toEqual([id]);
		const reads = async () =>
			(await eventsOf(starter)).flatMap((e) =>
				(e.kind === "operator_message" || e.kind === "message_received") && JSON.stringify(e).includes(id)
					? [e.kind === "operator_message" ? `message delivered: ${e.delivered}` : "received"]
					: [],
			);
		expect(await reads()).toEqual([]);
		await pl.api(`/threads/${starter}/messages/${id}/now`, { method: "POST" });
		await eventually(reads, (r) => r.includes("received"), "the starter's agent to receive the report", 30_000);
		expect(await reads()).toEqual(["message delivered: true", "received"]);
		expect((await readThreadMessage(pl, id)).state).toBe("delivered");
	});
});

describe("Two calls that arrive together at one below a cap", () => {
	// No dispatch: a started or woken thread stays queued, so only the two calls change the counts.
	beforeAll(async () => {
		await pauseDispatch(pl);
	});

	afterAll(async () => {
		await setTree("allow");
		await resumeDispatch(pl);
	});

	async function caps(over: Record<string, number>) {
		const settings = ({ agentsStartThreads: "allow", children: 20, perTree: 50, pairPerDay: 1000, turnsPerDay: 10_000, ...over });
		await storeTreeSettings(pl, settings);
	}

	async function thread(title: string, data: { parentId?: string; status?: string } = {}) {
		return (
			await storeThread(pl, { status: "completed", title, harness: "claude-code", lastTurnOutcome: "answered", ...data })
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

	const usedToday = () => readTurnsUsedToday(pl);

	/** Fills the day with old-news rows until exactly one more turn fits, and sets that cap. */
	async function oneTurnLeft() {
		const filler = await thread("race filler");
		const peer = await thread("race filler peer");
		do {
			await storeThreadMessage(pl, { rootId: filler, fromId: filler, toId: peer, type: "message", text: "filler", mode: "queue", state: "delivered", requestId: randomUUID() });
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
	const stored = (fromId: string) => readSentMessages(pl, fromId);
	const asStored = (to: string, requestId: string, state: string) => ({ toId: to, text: `note ${requestId}`, mode: "queue", requestId, state });

	/** A started thread holds the start's title, its first letter raised, and its job the brief after the line naming its starter. */
	async function expectStarted(id: string, parentId: string, title: string) {
		const { title: storedTitle, parentId: storedParent } = await readThreadRow(pl, id);
		expect({ title: storedTitle, parentId: storedParent }).toEqual({ title, parentId });
		const job = (await readJobPayload(pl, id)) as { chat: { text: string } };
		expect(job.chat.text.split("\n\n")[1]).toBe("Check the cache settings for this service.");
	}

	it("pair cap: of two sends at one below it, one is delivered and the other is held", async () => {
		await caps({ pairPerDay: 2 });
		const { from, a, call } = await trio();
		expect((await call("pl_thread_send", send(a, "pair-0"))).value.status).toBe("delivered");
		const answers = await Promise.all([call("pl_thread_send", send(a, "pair-1")), call("pl_thread_send", send(a, "pair-2"))]);
		expect(answers.map((x) => x.value.status).sort()).toEqual(["delivered", "held"]);
		expect(answers.find((x) => x.value.status === "held")?.value.note).toMatch(/have sent each other 2 messages in 24 hours, the cap\./);
		expect(await stored(from)).toEqual([
			asStored(a, "pair-0", "delivered"),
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
		expect(await stored(from)).toEqual([answers[0]?.isError ? asStored(b, "day-b", "delivered") : asStored(a, "day-a", "delivered")]);
		expect(await usedToday()).toBe(limit);
	});

	it("daily cap: of a start and a send at one below it, exactly one is admitted", async () => {
		const { from, a, call } = await trio();
		const limit = await oneTurnLeft();
		// The overlap, made certain: the start, already past its cap check, reads its subject and goes on to
		// write its thread only once the send has answered (or after 2 s, when the send waits for the start).
		const hold = await holdStartBeforeItsWrite(pl, from);
		let answers: ToolAnswer[];
		try {
			const starting = call("pl_thread_start", startArgs("day-start"));
			// A start refused before its write never reaches the hold.
			await Promise.race([hold.atWrite, starting]);
			const sending = call("pl_thread_send", send(a, "day-send")).finally(hold.release);
			answers = await Promise.all([starting, sending]);
		} finally {
			hold.restore();
		}
		const { admitted, refused } = split(answers);
		expect(admitted).toHaveLength(1);
		expect(refused.map((x) => x.value)).toEqual([dailyRefusal(limit)]);
		// The start is held until the send has answered, so the send takes the last turn.
		expect(answers[0]?.isError).toBe(true);
		expect(await stored(from)).toEqual([asStored(a, "day-send", "delivered")]);
		// Only its two receivers: the refused start left no thread behind.
		expect(await countThreads(pl, from)).toBe(2);
		expect(await usedToday()).toBe(limit);
	});

	it("duplicate requestId: two identical sends that fill the daily cap store one row and both get its id", async () => {
		const { from, a, call } = await trio();
		const limit = await oneTurnLeft();
		// The overlap, made certain: the second call counts the day only once the first call's row is written
		// (or after 2 s, for a send that counts and writes without this delegate).
		const hold = await holdSecondCountUntilFirstSend(pl);
		let answers: ToolAnswer[];
		try {
			answers = await Promise.all([call("pl_thread_send", send(a, "twice")), call("pl_thread_send", send(a, "twice"))]);
		} finally {
			hold.restore();
		}
		const rows = await readThreadMessages(pl, { fromId: from });
		expect(rows).toHaveLength(1);
		expect(await stored(from)).toEqual([asStored(a, "twice", "delivered")]);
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
		expect(await countThreads(pl, from)).toBe(2);
		await expectStarted(admitted[0]?.value.id as string, from, answers[0]?.isError ? "Child-2" : "Child-1");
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
		await storeSubagentRows(pl, [
				...Array.from({ length: 55 }, (_, i) => row(pad(i), i, null)),
				row("n1", 100, "p00"),
				row("n2", 101, "p00"),
				row("g1", 102, "n1"),
		]);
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
		await storeSubagentRows(pl, [
				row(long("a"), 200, "n2"),
				row(long("b"), 201, "n2"),
				row("of-a", 202, long("a")),
				row("of-b", 203, long("b")),
			]);
		const read = async (query: Record<string, string>) => (await (await get(`?${new URLSearchParams(query)}`)).json()) as Page;

		const first = await read({ parent: "n2", limit: "1" });
		expect([first.subagents.map((a) => a.sessionId), first.next]).toEqual([[long("b")], long("b")]);
		const last = await read({ parent: "n2", limit: "1", before: first.next ?? "" });
		expect([last.subagents.map((a) => a.sessionId), last.next]).toEqual([[long("a")], null]);
		const children = await read({ parent: long("a") });
		expect(children.subagents.map((a) => [a.sessionId, a.parentSessionId])).toEqual([["of-a", long("a")]]);
	});
});
