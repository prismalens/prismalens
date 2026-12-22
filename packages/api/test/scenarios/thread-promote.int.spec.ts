// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ThreadFeed, ThreadRow } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { toolClient } from "./support/tool-client.js";

vi.setConfig({ testTimeout: 60_000 }); // a continued thread runs the fake agent

const pl = new ScenarioApp({ mcp: true });

const db = () => pl.prisma();

/** A stored thread with no run behind it. */
async function thread(data: Record<string, unknown> = {}) {
	return (await db()).investigation.create({
		data: { kind: "chat", status: "completed", title: "A thread", harness: "claude-code", lastTurnOutcome: "answered", ...data },
	});
}
const startedBy = (parent: string, data: Record<string, unknown> = {}) =>
	thread({ parentId: parent, rootId: parent, depth: 1, ...data });

const row = async (id: string) => (await db()).investigation.findUniqueOrThrow({ where: { id } });

const promote = (id: string, promoted: boolean) => pl.fetchAs("POST", `${threadPath(id)}/promote`, { promoted });

async function answer(res: Response) {
	return { status: res.status, body: (await res.json()) as unknown };
}

const feed = (query = "") => pl.api<ThreadFeed>(`/threads/feed?limit=100${query}`);
const rows = (f: ThreadFeed) => f.units.flatMap((u) => u.threads);
const feedRow = async (id: string) => rows(await feed()).find((t) => t.id === id) as ThreadRow;

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

beforeEach(async () => {
	const prisma = await db();
	await prisma.threadMessage.deleteMany();
	await prisma.toolAsk.deleteMany();
	await prisma.investigation.updateMany({ data: { parentId: null } });
	await prisma.investigation.deleteMany();
});

describe("POST /threads/{id}/promote", () => {
	it("sets promotedAt and answers {id, promoted}, the same when repeated, and clears it on false", async () => {
		const starter = await thread();
		const child = await startedBy(starter.id);
		const before = Date.now();

		expect(await answer(await promote(child.id, true))).toEqual({ status: 200, body: { id: child.id, promoted: true } });
		const set = (await row(child.id)).promotedAt?.getTime() ?? 0;
		expect(set).toBeGreaterThanOrEqual(before);
		expect(set).toBeLessThanOrEqual(Date.now());
		expect(await answer(await promote(child.id, true))).toEqual({ status: 200, body: { id: child.id, promoted: true } });

		expect(await answer(await promote(child.id, false))).toEqual({ status: 200, body: { id: child.id, promoted: false } });
		expect((await row(child.id)).promotedAt).toBeNull();
		expect(await answer(await promote(child.id, false))).toEqual({ status: 200, body: { id: child.id, promoted: false } });
	});

	it("leaves the id, parentId, rootId, workspace, session, children, events, updatedAt and place in the list as they were", async () => {
		const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
		const starter = await thread({ updatedAt: at(1), createdAt: at(1) });
		const child = await startedBy(starter.id, {
			updatedAt: at(2),
			createdAt: at(2),
			workspace: JSON.stringify({ layout: "single", cwd: "/work/child", repos: [] }),
			acpSessionId: "session-child",
		});
		await startedBy(child.id, { updatedAt: at(3), createdAt: at(3) });
		const newer = await thread({ updatedAt: at(4), createdAt: at(4) });
		await (await db()).investigationEvent.create({
			data: { investigationId: child.id, seq: 0, branchId: "run", event: JSON.stringify({ kind: "agent_step", text: "Done." }) },
		});
		const snapshot = async () => {
			const prisma = await db();
			const { promotedAt, ...own } = await row(child.id);
			return {
				own,
				children: await prisma.investigation.findMany({ where: { parentId: child.id } }),
				events: await prisma.investigationEvent.findMany({ where: { investigationId: child.id } }),
				list: rows(await feed()).map((t) => [t.id, t.lastActivityAt]),
			};
		};
		const before = await snapshot();
		expect(before.list.map(([id]) => id)).toContain(newer.id);

		expect((await promote(child.id, true)).status).toBe(200);
		expect(await snapshot()).toEqual(before);
		expect((await promote(child.id, false)).status).toBe(200);
		expect(await snapshot()).toEqual(before);
	});

	it("answers 404 for no thread", async () => {
		expect((await promote(randomUUID(), true)).status).toBe(404);
	});

	it.each([
		["a person's own thread", null],
		["a fork", "fork"],
		["a side question", "side question"],
	])("answers 409 for %s and stores nothing", async (_name, role) => {
		const parent = await thread();
		const target = role ? await thread({ parentId: parent.id, role }) : parent;

		const res = await promote(target.id, true);

		expect(res.status).toBe(409);
		expect((await row(target.id)).promotedAt).toBeNull();
	});

	it("shows startedBy.promoted on its feed row while promoted, and still does after a restart", async () => {
		const starter = await thread();
		const child = await startedBy(starter.id);
		const sibling = await startedBy(starter.id);

		expect((await promote(child.id, true)).status).toBe(200);
		const stored = (await row(child.id)).promotedAt;
		await pl.stop();
		await pl.boot();

		expect((await feedRow(child.id)).startedBy).toMatchObject({ id: starter.id, via: "agent", promoted: true });
		expect((await feedRow(sibling.id)).startedBy?.promoted ?? false).toBe(false);
		expect((await row(child.id)).promotedAt).toEqual(stored);

		expect((await promote(child.id, false)).status).toBe(200);
		expect((await feedRow(child.id)).startedBy?.promoted ?? false).toBe(false);
	}, 90_000);

	it("still carries pl_thread_send messages both ways while promoted", async () => {
		const value = JSON.stringify({ agentsStartThreads: "allow", children: 4, perTree: 10, pairPerDay: 20 });
		await (await db()).setting.upsert({ where: { key: "threads.tree" }, create: { key: "threads.tree", value }, update: { value } });
		const starter = await thread({ status: "running" });
		const child = await startedBy(starter.id, { status: "running" });
		expect((await promote(child.id, true)).status).toBe(200);

		const up = await (await toolClient(pl, child.id))("pl_thread_send", { to: "starter", text: "Up.", mode: "queue", requestId: "up" });
		const down = await (await toolClient(pl, starter.id))("pl_thread_send", { to: child.id, text: "Down.", mode: "queue", requestId: "down" });

		expect([up.isError, down.isError]).toEqual([false, false]);
		const stored = await (await db()).threadMessage.findMany({ orderBy: { requestId: "asc" }, select: { fromId: true, toId: true, text: true } });
		expect(stored).toEqual([
			{ fromId: starter.id, toId: child.id, text: "Down." },
			{ fromId: child.id, toId: starter.id, text: "Up." },
		]);
	});
});

describe("GET /threads/feed: working", () => {
	it("counts in runningStarted the pending and running threads its agent started, without promoted ones, forks and side questions", async () => {
		const starter = await thread();
		await startedBy(starter.id, { status: "running" });
		await startedBy(starter.id, { status: "pending" });
		await startedBy(starter.id, { status: "completed" });
		await startedBy(starter.id, { status: "running", promotedAt: new Date() });
		await thread({ parentId: starter.id, role: "fork", status: "running" });
		await thread({ parentId: starter.id, role: "side question", status: "running" });
		const idle = await thread();
		await startedBy(idle.id, { status: "completed" });

		expect((await feedRow(starter.id)).runningStarted).toBe(2);
		expect((await feedRow(idle.id)).runningStarted).toBeUndefined();
	});

	it("lists a pending or running thread as working, counts one per unit, and ?section=working filters to them", async () => {
		const running = await thread({ status: "running" });
		const pending = await thread({ status: "pending" });
		await thread({ status: "completed" });
		// Two threads of one incident are one unit.
		const incident = await (await db()).incident.create({ data: { number: 1, title: "Checkout slow" } });
		const first = await thread({ status: "running", incidentId: incident.id });
		const second = await thread({ status: "running", incidentId: incident.id });
		const live = [running.id, pending.id, first.id, second.id].sort();

		const all = await feed();
		expect([(await feedRow(running.id)).section, (await feedRow(pending.id)).section]).toEqual(["working", "working"]);
		expect(all.counts.working).toBe(3);
		const only = await feed("&section=working");
		expect(rows(only).map((t) => t.id).sort()).toEqual(live);
	});

	it("keeps a running thread with an open ask in needs", async () => {
		const asking = await thread({ status: "running" });
		const busy = await thread({ status: "running" });
		const askId = randomUUID();
		const openedAt = new Date();
		await (await db()).toolAsk.create({
			data: {
				askId,
				threadId: asking.id,
				status: "open",
				openedAt,
				ask: JSON.stringify({
					askId,
					threadId: asking.id,
					kind: "question",
					title: "Which pool?",
					openedAt: openedAt.toISOString(),
					source: { kind: "tool", tool: "pl_ask_user", requestId: "q-1" },
					requiresHost: false,
					questions: [{ id: "q", prompt: "Which pool?", multiSelect: false, allowOther: false, options: [{ id: "a", label: "Primary" }, { id: "b", label: "Replica" }] }],
				}),
			},
		});

		expect([(await feedRow(asking.id)).section, (await feedRow(busy.id)).section]).toEqual(["needs", "working"]);
		expect((await feed()).counts).toMatchObject({ needs: 1, working: 1 });
	});

	it("moves a thread out of working once it finishes", async () => {
		const t = await thread({ status: "running" });
		expect((await feedRow(t.id)).section).toBe("working");

		await (await db()).investigation.update({
			where: { id: t.id },
			data: { status: "completed", completedAt: new Date(), lastVisitedAt: new Date(Date.now() + 60_000) },
		});

		expect((await feedRow(t.id)).section).toBe("active");
		expect((await feed()).counts.working).toBe(0);
	});
});

const SUB = "sub-pool";
const TASK = "Trace why the PL-TASK connection pool drains";
const STEP = "PL-STEP: the pool config caps at ten";
const RESULT = "PL-RESULT: a leaked transaction holds them";

interface Shape {
	status?: string;
	state: "running" | "completed";
	result?: boolean;
	capped?: boolean;
}

/** A thread in a project whose agent ran one sub-agent, as the run's record stores it. */
async function withSubagent({ status = "completed", state, result, capped }: Shape) {
	const prisma = await db();
	const project = await pl.api<{ id: string }>("/repositories/source", {
		method: "POST",
		body: { source: pl.localRepo(randomUUID().slice(0, 8)) },
	});
	const folder = join(pl.workspace, `source-folder-${randomUUID().slice(0, 8)}`);
	const source = await thread({
		status,
		repositoryId: project.id,
		workspace: JSON.stringify({ layout: "single", cwd: folder, repos: [] }),
	});
	const ts = new Date().toISOString();
	const bodies: Record<string, unknown>[] = [
		{ kind: "agent_step", path: [], text: "Sending a helper.", toolCalls: [{ toolCallId: SUB, name: "Task", args: { description: "Pool", prompt: TASK } }] },
		{ kind: "subagent", path: [], sessionId: SUB, phase: "started", title: "Pool", task: TASK, state: "running" },
		{ kind: "agent_step", path: [SUB], text: STEP, toolCalls: [] },
		...(capped ? [{ kind: "subagent", path: [], sessionId: SUB, phase: "state", textCapped: true }] : []),
		...(state === "completed" ? [{ kind: "subagent", path: [], sessionId: SUB, phase: "state", state }] : []),
		...(result
			? [{ kind: "tool_result", path: [], result: { name: "Task", toolCallId: SUB, source: "Task", ok: true, preview: RESULT } }]
			: []),
	];
	await prisma.investigationEvent.createMany({
		data: bodies.map((b, seq) => ({
			investigationId: source.id,
			seq,
			branchId: "run",
			event: JSON.stringify({ runId: source.id, branchId: "run", label: null, seq, ts, ...b }),
		})),
	});
	await prisma.subagentSession.create({
		data: { investigationId: source.id, sessionId: SUB, title: "Pool", task: TASK, state, ...(state === "completed" ? { endedAt: new Date(ts) } : {}) },
	});
	return { source, folder, projectId: project.id };
}

const continueIt = (id: string, sessionId: string, text: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/subagents/${sessionId}/continue`, { text });

/** The first prompt of the agent session that got `text`, the thread namer's aside. */
function promptWith(text: string): string | null {
	const log = join(pl.fakeState, "prompts.jsonl");
	if (!existsSync(log)) return null;
	for (const line of readFileSync(log, "utf8").split("\n").filter(Boolean)) {
		const got = (JSON.parse(line) as { prompt: { text?: string }[] }).prompt.map((b) => b.text ?? "").join("");
		if (got.includes(text) && !got.startsWith("You name threads.")) return got;
	}
	return null;
}

/** Continues the sub-agent and returns the new thread's id and what its agent was sent. */
async function carried(sourceId: string) {
	const text = `Carry on from here ${randomUUID()}`;
	const res = await continueIt(sourceId, SUB, text);
	const body = (await res.json()) as { investigationId: string };
	expect(res.status).toBe(200);
	const prompt = await eventually(
		async () => promptWith(text),
		(p) => p !== null,
		"the fake agent to get the new thread's prompt",
		30_000,
	);
	await eventually(
		() => pl.investigation(body.investigationId),
		(i) => !["pending", "running"].includes(i.status),
		"the new thread's run to end",
		30_000,
	);
	return { id: body.investigationId, text, prompt: prompt as string };
}

describe("POST /threads/{id}/subagents/{sessionId}/continue", () => {
	it("starts a fork of the thread with the same project and agent, opening with the text, and carries the task, step, result and folder", async () => {
		const { source, folder, projectId } = await withSubagent({ state: "completed", result: true });

		const made = await carried(source.id);

		expect(made.id).not.toBe(source.id);
		expect(await row(made.id)).toMatchObject({ parentId: source.id, rootId: null, depth: 0, role: "fork", repositoryId: projectId, harness: "claude-code" });
		const job = await (await db()).job.findUniqueOrThrow({ where: { investigationId: made.id } });
		expect((JSON.parse(job.payload) as { chat: { text: string } }).chat.text).toBe(made.text);
		expect(made.prompt).toContain(TASK);
		expect(made.prompt).toContain(STEP);
		expect(made.prompt).toContain(RESULT);
		expect(made.prompt).toContain(folder);
	});

	it("says the result was not captured for a completed sub-agent with none", async () => {
		const { source, folder } = await withSubagent({ state: "completed" });

		const { prompt } = await carried(source.id);

		expect(prompt).toContain(TASK);
		expect(prompt).toContain(STEP);
		expect(prompt).toContain(folder);
		expect(prompt).toMatch(/not captured/i);
	});

	it("says a running sub-agent is still running, carrying its task, step and folder", async () => {
		const { source, folder } = await withSubagent({ status: "running", state: "running" });

		const { prompt } = await carried(source.id);

		expect(prompt).toContain(TASK);
		expect(prompt).toContain(STEP);
		expect(prompt).toContain(folder);
		expect(prompt).toMatch(/still running/i);
	});

	it("says a capped sub-agent's text was cut, carrying its task, step, result and folder", async () => {
		const { source, folder } = await withSubagent({ state: "completed", result: true, capped: true });

		const { prompt } = await carried(source.id);

		expect(prompt).toContain(TASK);
		expect(prompt).toContain(STEP);
		expect(prompt).toContain(RESULT);
		expect(prompt).toContain(folder);
		expect(prompt).toMatch(/\bcut\b/i);
	});

	it("leaves the source thread, its events and the sub-agent row untouched", async () => {
		const { source } = await withSubagent({ state: "completed", result: true });
		const snapshot = async () => {
			const prisma = await db();
			return {
				thread: await row(source.id),
				events: await prisma.investigationEvent.findMany({ where: { investigationId: source.id }, orderBy: { seq: "asc" } }),
				subagents: await prisma.subagentSession.findMany({ where: { investigationId: source.id } }),
				job: await prisma.job.findUnique({ where: { investigationId: source.id } }),
			};
		};
		const before = await snapshot();

		await carried(source.id);

		expect(await snapshot()).toEqual(before);
	});

	it("answers 404 for a sub-agent that thread does not have, and starts no thread", async () => {
		const { source } = await withSubagent({ state: "completed" });
		const other = await thread();
		const count = await (await db()).investigation.count();

		expect((await continueIt(source.id, "sub-missing", "Go on.")).status).toBe(404);
		expect((await continueIt(other.id, SUB, "Go on.")).status).toBe(404);
		expect(await (await db()).investigation.count()).toBe(count);
	});
});
