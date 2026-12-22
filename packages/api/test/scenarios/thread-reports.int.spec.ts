// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { type CanonicalEvent, partsOf } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRun } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 93_000 }); // slowest test 30912 ms; 3x, rounded up to the second, at least 5 s (#1154)

const pl = new ScenarioApp({ mcp: true });
const CLOSING = "The pool is exhausted by retries from the api.";
const SECOND = "The pool is still exhausted.";
const SILENT = "It finished without a closing message.";
const WAIT_MS = 20_000;

beforeAll(async () => {
	await pl.boot();
}, 120_000);

afterAll(async () => {
	await pl.dispose();
});

const OPEN = { agentsStartThreads: "allow", children: 20, perTree: 50, turnsPerDay: 10_000, pairPerDay: 1_000 };

async function setTree(over: Record<string, unknown> = {}) {
	const value = JSON.stringify({ ...OPEN, ...over });
	await (await pl.prisma()).setting.upsert({
		where: { key: "threads.tree" },
		create: { key: "threads.tree", value },
		update: { value },
	});
}

beforeEach(async () => {
	await setTree();
});

async function tree() {
	const { ThreadTreeService } = await import("../../src/modules/thread-tree/thread-tree.service.js");
	const service = pl.resolve<InstanceType<typeof ThreadTreeService>>(ThreadTreeService);
	if (!service) throw new Error("ThreadTreeService did not resolve");
	return service;
}

/** Two passes: the first may be one already in flight, started before the state it should see. */
async function tick() {
	const t = await tree();
	await t.tick();
	await t.tick();
}

const row = async (id: string) => (await pl.prisma()).investigation.findUniqueOrThrow({ where: { id } });

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const rows = await (await pl.prisma()).investigationEvent.findMany({
		where: { investigationId: id },
		orderBy: [{ seq: "asc" }, { branchId: "asc" }],
	});
	return rows.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

const ends = async (id: string, status: "completed" | "failed" | "cancelled") => {
	await eventually(
		() => pl.investigation(id),
		(i) => i.status === status,
		`thread ${id} to be ${status}`,
		WAIT_MS,
	);
};

/** The turn's words reach the agent, so a release or a stop lands on a turn in progress. */
const prompted = async (id: string) => {
	await eventually(
		() => eventsOf(id),
		(es) => es.some((e) => e.kind === "turn_input"),
		`thread ${id}'s turn to begin`,
		WAIT_MS,
	);
};

async function person(session: string, text = "Why is the pool exhausted?") {
	const id = await pl.startChat(`fake-session:${session} ${text}`);
	return id;
}

async function idleStarter(session = "report-starter") {
	const id = await person(session);
	await ends(id, "completed");
	return id;
}

const startArgs = (session: string, over: Record<string, unknown> = {}, words = "") => ({
	title: `Check ${session}`,
	brief: `Check the database pool and say what you see. fake-session:${session} ${words}`.trim(),
	workspace: { kind: "same_project_fresh" },
	requestId: randomUUID(),
	...over,
});

async function call(callerId: string, name: string, args: Record<string, unknown>) {
	return (await toolClient(pl, callerId))(name, args);
}

async function child(starter: string, session: string, over: Record<string, unknown> = {}, words = "") {
	const answer = await call(starter, "pl_thread_start", startArgs(session, over, words));
	expect(answer.value).toMatchObject({ status: "started" });
	return answer.value.id as string;
}

/** A started thread held mid-turn; `release` lets it close. */
async function heldChild(starter: string, over: Record<string, unknown> = {}) {
	const key = `child-${randomUUID()}`;
	const id = await child(starter, "report-held", over, key);
	await prompted(id);
	return {
		id,
		release: async () => {
			releaseRun(key, pl.fakeState);
			await ends(id, "completed");
		},
	};
}

async function say(id: string, text: string) {
	await pl.api(`${threadPath(id)}/messages`, { method: "POST", body: { text } });
}

async function results(starter: string) {
	return (await pl.prisma()).threadMessage.findMany({
		where: { toId: starter, type: "result" },
		orderBy: { createdAt: "asc" },
	});
}

const resultsWhen = (starter: string, count: number) =>
	eventually(
		async () => {
			await (await tree()).tick();
			return results(starter);
		},
		(r) => r.length >= count,
		`${count} result(s) for ${starter}`,
		WAIT_MS,
	);

const delivered = (starter: string, count: number) =>
	eventually(
		() => results(starter),
		(r) => r.filter((m) => m.state === "delivered").length >= count,
		`${count} delivered result(s) for ${starter}`,
		WAIT_MS,
	);

/** The lines a result is made of, blank ones apart. */
const lines = (text: string) => text.split("\n").filter((l) => l.trim());
const pointer = (id: string) => `Read the whole thread with pl_thread_read: /threads/${id}`;

/** Each message the starter's agent was given, as who each of its parts is from. */
async function turns(starter: string) {
	return (await eventsOf(starter)).flatMap((e) =>
		e.kind === "operator_message" && e.delivered !== false
			? [partsOf(e).flatMap((p) => (p.origin.kind === "child" ? [p.origin.id] : p.origin.kind === "person" ? [p.text] : []))]
			: [],
	).filter((t) => t.length);
}

const turnsWith = (starter: string, id: string) =>
	eventually(
		() => turns(starter),
		(t) => t.some((from) => from.includes(id)),
		`${id}'s result to reach ${starter}'s agent`,
		WAIT_MS,
	);

const turnCount = async (id: string) => (await eventsOf(id)).filter((e) => e.kind === "turn_input").length;

describe("A started thread that finishes sends its starter a result", () => {
	it("Given report left out, Then it stores on_end and queues one result: its closing message, then where to read it, keyed by that end, and the idle starter reads it", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		const [result] = await resultsWhen(starter, 1);
		const done = await row(id);
		expect(done.report).toBe("on_end");
		expect(done.reportedAt).not.toBeNull();
		expect(result).toMatchObject({ fromId: id, toId: starter, type: "result", requestId: `result:${done.completedAt?.toISOString()}` });
		expect(lines(result?.text as string)).toEqual([CLOSING, pointer(id)]);
		await delivered(starter, 1);
		await turnsWith(starter, id);
		await ends(starter, "completed");
		await tick();
		expect((await turns(starter)).filter((t) => t.includes(id))).toEqual([[id]]);
		expect(await results(starter)).toHaveLength(1);
		expect((await eventsOf(starter)).flatMap((e) => (e.kind === "thread_message" ? [[e.direction, e.type, e.peerId, e.text]] : []))).toEqual([
			["received", "result", id, result?.text],
		]);
	});

	it("Given a sub-agent that spoke after the thread's last words, Then the result carries the thread's words, not the sub-agent's", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-subagent");
		await ends(id, "completed");
		const steps = (await eventsOf(id)).flatMap((e) => (e.kind === "agent_step" && e.text ? [e] : []));
expect(steps.at(-1)?.path.length).toBeGreaterThan(0);
		const [result] = await resultsWhen(starter, 1);
		expect(lines(result?.text as string)).toEqual([CLOSING, pointer(id)]);
	});

	it("Given a closing message too long to carry, Then the result is at most 2,000 characters, marks the cut and still ends with where to read it", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-long");
		await ends(id, "completed");
		const [result] = await resultsWhen(starter, 1);
		const text = result?.text as string;
		expect(text.length).toBeLessThanOrEqual(2_000);
		expect(text.length).toBeGreaterThan(1_900);
		expect(text.startsWith("word word word")).toBe(true);
		expect(lines(text).at(-1)).toBe(pointer(id));
		expect(text.slice(0, text.lastIndexOf(pointer(id))).trimEnd().endsWith("…")).toBe(true);
	});

	it("Given a second turn its starter's message began, Then each finish sends one result, and one with no answer says so", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-silent");
		await ends(id, "completed");
		await resultsWhen(starter, 1);
		const first = (await row(id)).completedAt;
		expect((await call(starter, "pl_thread_send", { to: id, text: "Check once more.", mode: "queue", requestId: randomUUID() })).isError).toBe(false);
		await eventually(
			() => row(id),
			(r) => r.status === "completed" && r.completedAt?.getTime() !== first?.getTime(),
			"the second turn to end",
			WAIT_MS,
		);
		await resultsWhen(starter, 2);
		await tick();
		const all = await results(starter);
		expect(all.map((m) => lines(m.text))).toEqual([
			[CLOSING, pointer(id)],
			[SILENT, pointer(id)],
		]);
		expect(all[1]?.requestId).toBe(`result:${(await row(id)).completedAt?.toISOString()}`);
	});
});

describe("No result is sent", () => {
	/** A thread beside the excluded one that does report, so the pass that should skip it has run. */
	async function control(starter: string) {
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		return id;
	}
	const senders = async (starter: string) => (await results(starter)).map((m) => m.fromId);

	it("Given report none, Then the thread stores it and its finish sends nothing", async () => {
		const starter = await idleStarter();
		const quiet = await child(starter, "report-child", { report: "none" });
		await ends(quiet, "completed");
		const other = await control(starter);
		await resultsWhen(starter, 1);
		await tick();
		expect((await row(quiet)).report).toBe("none");
		expect(await senders(starter)).toEqual([other]);
	});

	it("Given a person's fork and side question of the starter, Then they store no report setting and their finish sends nothing", async () => {
		const starter = await idleStarter();
		const made: string[] = [];
		for (const mode of ["fork", "side"]) {
			const { investigationId: id } = await pl.api<{ investigationId: string }>(`${threadPath(starter)}/fork`, {
				method: "POST",
				body: { mode, text: "What about the replica?" },
			});
			await ends(id, "completed");
			made.push(id);
		}
		const other = await control(starter);
		await resultsWhen(starter, 1);
		await tick();
		expect(await Promise.all(made.map(async (id) => (await row(id)).report))).toEqual([null, null]);
		expect(await senders(starter)).toEqual([other]);
	});

	it("Given a thread the person promoted, Then its finish sends nothing, and demoting it sends nothing for that end", async () => {
		const starter = await idleStarter();
		const kept = await heldChild(starter);
		await pl.api(`${threadPath(kept.id)}/promote`, { method: "POST", body: { promoted: true } });
		await kept.release();
		const other = await control(starter);
		await resultsWhen(starter, 1);
		await tick();
		expect(await senders(starter)).toEqual([other]);
		await pl.api(`${threadPath(kept.id)}/promote`, { method: "POST", body: { promoted: false } });
		await tick();
		expect(await senders(starter)).toEqual([other]);
	});

	it("Given a thread that already messaged its starter in that turn, Then no result follows that turn, and a later silent-handed turn sends one", async () => {
		const starter = await idleStarter();
		const told = await child(starter, "tree-child", {}, "send-to:starter");
		await ends(told, "completed");
		const other = await control(starter);
		await resultsWhen(starter, 1);
		await tick();
		expect(await senders(starter)).toEqual([other]);
		expect((await call(starter, "pl_thread_send", { to: told, text: "Check once more.", mode: "queue", requestId: randomUUID() })).isError).toBe(false);
		await resultsWhen(starter, 2);
		expect(await senders(starter)).toEqual([other, told]);
	});

	it("Given a turn a person's message started, Then its finish sends nothing", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		await resultsWhen(starter, 1);
		const first = (await row(id)).completedAt;
		await say(id, "And the replica?");
		await eventually(
			() => row(id),
			(r) => r.status === "completed" && r.completedAt?.getTime() !== first?.getTime(),
			"the person's turn to end",
			WAIT_MS,
		);
		await tick();
		expect(await senders(starter)).toEqual([id]);
	});

	it("Given a started thread that fails or is stopped, Then its starter gets only the stop notice", async () => {
		const starter = await idleStarter();
		const failed = await child(starter, "failure");
		await ends(failed, "failed");
		const stopped = await heldChild(starter);
		await pl.api(`${threadPath(stopped.id)}/cancel`, { method: "POST" });
		await ends(stopped.id, "cancelled");
		const other = await control(starter);
		await resultsWhen(starter, 1);
		await tick();
		const from = await (await pl.prisma()).threadMessage.findMany({ where: { fromId: { in: [failed, stopped.id] } } });
		expect(from.map((m) => [m.fromId, m.type]).sort()).toEqual([[failed, "notice"], [stopped.id, "notice"]].sort());
		expect(await senders(starter)).toEqual([other]);
	});
});

describe("A result reaches its starter", () => {
	it("Given a starter still working, Then nothing is handed to it until its turn ends, and then both results arrive as one turn, each from its own thread", async () => {
		const key = `starter-${randomUUID()}`;
		const starter = await person("report-starter-held", key);
		await prompted(starter);
		const a = await child(starter, "report-child");
		const b = await child(starter, "report-child");
		await ends(a, "completed");
		await ends(b, "completed");
		await resultsWhen(starter, 2);
		await tick();
expect((await results(starter)).map((m) => m.state)).toEqual(["queued", "queued"]);
		expect((await turns(starter)).filter((t) => t.includes(a) || t.includes(b))).toEqual([]);
		releaseRun(key, pl.fakeState);
		await delivered(starter, 2);
		await turnsWith(starter, a);
		await ends(starter, "completed");
		const got = (await turns(starter)).filter((t) => t.includes(a) || t.includes(b));
		expect(got.map((t) => [...t].sort())).toEqual([[a, b].sort()]);
		const received = (await eventsOf(starter)).flatMap((e) => (e.kind === "thread_message" ? [[e.direction, e.type, e.peerId]] : []));
		expect(received.sort()).toEqual([["received", "result", a], ["received", "result", b]].sort());
	});

	it("Given a starter whose turn failed, Then a result reopens it", async () => {
		const key = `unread-${randomUUID()}`;
		const starter = await person("report-unread", key);
		await prompted(starter);
		const kid = await heldChild(starter);
		releaseRun(key, pl.fakeState);
		await ends(starter, "failed");
		await kid.release();
		await resultsWhen(starter, 1);
		await delivered(starter, 1);
		await turnsWith(starter, kid.id);
		await ends(starter, "completed");
	});

	it("Given a starter the person stopped, Then the result stays queued and wakes nothing, and arrives after the turn the person's next message begins", async () => {
		const key = `starter-${randomUUID()}`;
		const starter = await person("report-starter-held", key);
		await prompted(starter);
		const kid = await heldChild(starter);
		await pl.api(`${threadPath(starter)}/cancel`, { method: "POST" });
		await ends(starter, "cancelled");
		await kid.release();
		await resultsWhen(starter, 1);
		await tick();
		expect((await results(starter)).map((m) => m.state)).toEqual(["queued"]);
		expect((await row(starter)).status).toBe("cancelled");
		await say(starter, "Carry on.");
		await delivered(starter, 1);
		await turnsWith(starter, kid.id);
		expect((await turns(starter)).slice(-2)).toEqual([["Carry on."], [kid.id]]);
	});

	it("Given a person's message being answered and another queued, Then both are answered first and the results follow as one turn", async () => {
		const starter = await idleStarter();
		const a = await heldChild(starter);
		const b = await heldChild(starter);
		const key = `HOLD-${randomUUID()}`;
		const before = await turnCount(starter);
		await say(starter, `First question ${key}`);
		await eventually(() => turnCount(starter), (n) => n > before, "the person's turn to begin", WAIT_MS);
		await a.release();
		await resultsWhen(starter, 1);
		await say(starter, "Second question");
		await b.release();
		await resultsWhen(starter, 2);
		await tick();
expect((await results(starter)).map((m) => m.state)).toEqual(["queued", "queued"]);
		releaseRun(key, pl.fakeState);
		await delivered(starter, 2);
		await turnsWith(starter, b.id);
		const got = (await turns(starter)).slice(-3);
		expect(got.map((t) => [...t].sort())).toEqual([[`First question ${key}`], ["Second question"], [a.id, b.id].sort()]);
	});

	it("Given a person who stops the starter during the turn that carried a result, Then no further turn starts for it", async () => {
		const starter = await idleStarter("report-starter-slow-reader");
		const before = await turnCount(starter);
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		await resultsWhen(starter, 1);
		await eventually(() => turnCount(starter), (n) => n > before, "the result's turn to begin", WAIT_MS);
		await pl.api(`${threadPath(starter)}/cancel`, { method: "POST" });
		await ends(starter, "cancelled");
		const stoppedAt = await turnCount(starter);
		await tick();
		await tick();
		expect((await row(starter)).status).toBe("cancelled");
		expect(await turnCount(starter)).toBe(stoppedAt);
	});
});

describe("A restart loses no result and doubles none", () => {
	async function restart() {
		await pl.stop();
		await pl.boot();
	}

	it("Given a thread that finished over an hour before PrismaLens came back, Then it reports once", async () => {
		const starter = await idleStarter();
		const kid = await heldChild(starter);
		// No pass runs from here to the restart, as when PrismaLens is down at the finish.
		await (await tree()).onModuleDestroy();
		await kid.release();
		expect(await results(starter)).toEqual([]);
		await (await pl.prisma()).investigation.update({
			where: { id: kid.id },
			data: { completedAt: new Date(Date.now() - 2 * 60 * 60_000) },
		});
		await restart();
		await resultsWhen(starter, 1);
		await delivered(starter, 1);
		await ends(starter, "completed");
		await restart();
		await tick();
		expect((await results(starter)).map((m) => m.fromId)).toEqual([kid.id]);
		expect((await turns(starter)).filter((t) => t.includes(kid.id))).toEqual([[kid.id]]);
	});

	it("Given a result written for a settled starter, Then it wakes nothing, survives a restart and is delivered once when the starter is open again", async () => {
		const starter = await idleStarter();
		const kid = await heldChild(starter);
		await (await pl.prisma()).investigation.update({ where: { id: starter }, data: { settledAt: new Date() } });
		await kid.release();
		await resultsWhen(starter, 1);
		await tick();
		const before = await turnCount(starter);
		await restart();
		await tick();
		expect((await results(starter)).map((m) => m.state)).toEqual(["queued"]);
		expect(await turnCount(starter)).toBe(before);
		await (await pl.prisma()).investigation.update({ where: { id: starter }, data: { settledAt: null } });
		await delivered(starter, 1);
		await turnsWith(starter, kid.id);
		await ends(starter, "completed");
		await tick();
		expect((await turns(starter)).filter((t) => t.includes(kid.id))).toEqual([[kid.id]]);
		expect(await results(starter)).toHaveLength(1);
	});
});

describe("Results and the caps", () => {
	/** What the daily cap counts: agent starts, and messages neither held nor a stop notice, in 24 hours. */
	async function usedToday() {
		const db = await pl.prisma();
		const since = new Date(Date.now() - 24 * 60 * 60_000);
		const starts = await db.investigation.count({
			where: { parentId: { not: null }, promotedAt: null, createdAt: { gte: since }, OR: [{ role: null }, { role: { notIn: ["fork", "side question"] } }] },
		});
		const messages = await db.threadMessage.count({ where: { createdAt: { gte: since }, state: { not: "held" }, type: { not: "notice" } } });
		return starts + messages;
	}

	/** The setting takes no cap under 10, so the day is filled that far first. */
	async function fillDay() {
		const db = await pl.prisma();
		const thread = async () =>
			(await db.investigation.create({ data: { kind: "chat", status: "completed", title: "filler", harness: "claude-code" } })).id;
		const [fromId, toId] = [await thread(), await thread()];
		while ((await usedToday()) < 10)
			await db.threadMessage.create({
				data: { rootId: fromId, fromId, toId, type: "message", text: "filler", state: "delivered", requestId: randomUUID() },
			});
		return usedToday();
	}

	it("Given the daily cap reached, Then a result stays queued and wakes nothing until there is room", async () => {
		const starter = await idleStarter();
		const kid = await heldChild(starter);
		await setTree({ turnsPerDay: await fillDay() });
		await kid.release();
		await resultsWhen(starter, 1);
		const before = await turnCount(starter);
		await tick();
		expect((await results(starter)).map((m) => m.state)).toEqual(["queued"]);
		expect(await turnCount(starter)).toBe(before);
		await setTree();
		await delivered(starter, 1);
		await turnsWith(starter, kid.id);
	});

	it("Given a delivered result, Then it counts in the daily cap", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		await resultsWhen(starter, 1);
		await delivered(starter, 1);
		await ends(starter, "completed");
		const used = await fillDay();
		await setTree({ turnsPerDay: used });
		const refused = await call(starter, "pl_thread_start", startArgs("report-child"));
		expect(refused.value).toMatchObject({
			error: "limit_reached",
			message: `Agents have started or messaged ${used} threads in the last 24 hours, the daily cap.`,
		});
	});

	it("Given a result between two threads, Then it does not count in the cap on their messages", async () => {
		const starter = await idleStarter();
		const id = await child(starter, "report-child");
		await ends(id, "completed");
		await resultsWhen(starter, 1);
		await delivered(starter, 1);
		// Two is the lowest cap: the second message is held only if the result counted as one.
		await setTree({ pairPerDay: 2 });
		const send = async (text: string) =>
			(await call(starter, "pl_thread_send", { to: id, text, mode: "queue", requestId: randomUUID() })).value.status;
		expect(["queued", "delivered", "reopened"]).toContain(await send("Check once more."));
		expect(["queued", "delivered", "reopened"]).toContain(await send("And the replica."));
	});
});

describe("Threads an agent starts reach three deep", () => {
	const start = async (from: string) => child(from, "report-child", { report: "none" });

	it("Given a thread three starts below a person's, Then its start is refused with no thread and no card, until the person promotes it", async () => {
		const root = await idleStarter();
		const one = await start(root);
		const two = await start(one);
		const three = await start(two);
		await ends(three, "completed");
		expect(await Promise.all([one, two, three].map(async (id) => (await row(id)).depth))).toEqual([1, 2, 3]);
		await setTree({ agentsStartThreads: "ask" });
		const refused = await call(three, "pl_thread_start", startArgs("report-child"));
		expect(refused.value.error).toBe("limit_reached");
		const db = await pl.prisma();
		expect(await db.investigation.count({ where: { parentId: three } })).toBe(0);
		expect(await db.pendingAction.count({ where: { callerId: three } })).toBe(0);
		await setTree();
		await pl.api(`${threadPath(three)}/promote`, { method: "POST", body: { promoted: true } });
		const fresh = await start(three);
		expect((await row(fresh)).depth).toBe(1);
	});

	it("Given a person's fork of a thread two deep, Then the fork may still start one", async () => {
		const root = await idleStarter();
		const two = await start(await start(root));
		await ends(two, "completed");
		const { investigationId: fork } = await pl.api<{ investigationId: string }>(`${threadPath(two)}/fork`, {
			method: "POST",
			body: { mode: "fork", text: "Try the replica." },
		});
		await ends(fork, "completed");
		const made = await start(fork);
		expect((await row(made)).parentId).toBe(fork);
	});
});
