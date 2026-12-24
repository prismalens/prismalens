// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanonicalEvent, ThreadFeed, ThreadRow } from "@prismalens/contracts";
import { THREAD_RECORDS_PATH, threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeAgent, setFakeCapability } from "../../../../scripts/fakes/fake-acp-agent.mjs";
import type { CronService } from "../../src/modules/cron/cron.service.js";
import type { InvestigationsService } from "../../src/modules/investigations/investigations.service.js";
import type { ThreadTreeService } from "../../src/modules/thread-tree/thread-tree.service.js";
import type { SessionLifecycleService } from "../../src/modules/wakes/session-lifecycle.service.js";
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

describe("GET /threads/feed: working", () => {
	it("lists a pending or running thread as working, counts them, and ?section=working filters to them", async () => {
		const running = await thread({ status: "running" });
		const pending = await thread({ status: "pending" });
		await thread({ status: "completed" });
		const live = [running.id, pending.id].sort();

		const all = await feed();
		expect([(await feedRow(running.id)).section, (await feedRow(pending.id)).section]).toEqual(["working", "working"]);
		expect(all.counts.working).toBe(2);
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
const TOOL_OUTPUT = "PL-TOOL: max is 10";
const ASK = "PL-ASK: run the pool probe";
const RESULT = "PL-RESULT: a leaked transaction holds them";
const OUTER = "sub-outer";
const OUTER_SAID = "PL-OUTER-STEP: handing the pool to a helper";
const OUTER_RESULT = "PL-OUTER-RESULT: the deploy changed the pool size";
const WAIT = 30_000;

interface Shape {
	status?: string;
	state: "running" | "completed";
	result?: boolean;
	capped?: boolean;
	/** The sub-agent's last step already says the result. */
	saidLast?: boolean;
	/** The returned result as the record stores it, in place of `RESULT`. */
	preview?: string;
	/** A step of the sub-agent's own, before `STEP`. */
	earlier?: string;
	/** A step of the sub-agent's own, after its tool result. */
	last?: string;
	/** The sub-agent was started by another sub-agent, `OUTER`, not by the main agent. */
	nested?: boolean;
	source?: Record<string, unknown>;
}

/** A thread in a project whose agent ran one sub-agent, as the run's record stores it. */
async function withSubagent({ status = "completed", state, result, capped, saidLast, preview, earlier, last, nested, source: over }: Shape) {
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
		...over,
	});
	const ts = new Date().toISOString();
	// Where the call to the sub-agent and its return sit, and where its own work does.
	const caller = nested ? [OUTER] : [];
	const own = [...caller, SUB];
	const call = (toolCallId: string, description: string, prompt: string) => ({ toolCallId, name: "Task", args: { description, prompt } });
	const returned = (toolCallId: string, path: string[], preview: string) => ({
		kind: "tool_result",
		path,
		result: { name: "Task", toolCallId, source: "Task", ok: true, preview },
	});
	const step = (text: string) => ({ kind: "agent_step", path: own, text, toolCalls: [] });
	const bodies: Record<string, unknown>[] = [
		{ kind: "agent_step", path: [], text: "PL-PARENT: sending a helper.", toolCalls: [nested ? call(OUTER, "Outer", "Find the cause") : call(SUB, "Pool", TASK)] },
		...(nested
			? [
					{ kind: "subagent", path: [], sessionId: OUTER, phase: "started", title: "Outer", task: "Find the cause", state: "running" },
					{ kind: "agent_step", path: caller, text: OUTER_SAID, toolCalls: [call(SUB, "Pool", TASK)] },
				]
			: []),
		{ kind: "subagent", path: caller, sessionId: SUB, phase: "started", title: "Pool", task: TASK, state: "running" },
		...(earlier ? [step(earlier)] : []),
		{ kind: "agent_step", path: own, text: STEP, toolCalls: [{ toolCallId: "sub-call", name: "Bash", args: { command: "grep max pool.ts" } }] },
		{ kind: "permission_ask", path: own, askId: randomUUID(), title: ASK, detail: ASK, toolKind: "execute" },
		{ kind: "tool_result", path: own, result: { name: "Bash", toolCallId: "sub-call", source: "Bash", ok: true, preview: TOOL_OUTPUT } },
		...(saidLast ? [step(RESULT)] : []),
		...(last ? [step(last)] : []),
		...(capped ? [{ kind: "subagent", path: caller, sessionId: SUB, phase: "state", textCapped: true }] : []),
		...(state === "completed" ? [{ kind: "subagent", path: caller, sessionId: SUB, phase: "state", state }] : []),
		...(result ? [returned(SUB, caller, preview ?? RESULT)] : []),
		...(nested ? [returned(OUTER, [], OUTER_RESULT), { kind: "subagent", path: [], sessionId: OUTER, phase: "state", state }] : []),
	];
	await prisma.investigationEvent.createMany({
		data: bodies.map((b, seq) => ({
			investigationId: source.id,
			seq,
			branchId: "run",
			event: JSON.stringify({ runId: source.id, branchId: "run", label: null, seq, ts, ...b }),
		})),
	});
	const session = { investigationId: source.id, state, ...(state === "completed" ? { endedAt: new Date(ts) } : {}) };
	if (nested) await prisma.subagentSession.create({ data: { ...session, sessionId: OUTER, title: "Outer", task: "Find the cause" } });
	await prisma.subagentSession.create({
		data: { ...session, sessionId: SUB, title: "Pool", task: TASK, ...(nested ? { parentSessionId: OUTER } : {}) },
	});
	return { source, folder, projectId: project.id };
}

const continueIt = (id: string, sessionId: string) =>
	pl.fetchAs("POST", `${threadPath(id)}/subagents/${sessionId}/continue`, undefined);

/** Continues the sub-agent and returns the idle thread's id. */
async function idle(sourceId: string, sessionId = SUB): Promise<string> {
	const res = await answer(await continueIt(sourceId, sessionId));
	expect(res).toEqual({ status: 200, body: { investigationId: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
	return (res.body as { investigationId: string }).investigationId;
}

function logged(name: string): string[] {
	const file = join(pl.fakeState, name);
	return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

/** Every prompt an agent session got that carries `text`, the thread namer's aside. */
const promptsWith = (text: string) =>
	logged("prompts.jsonl")
		.map((l) => (JSON.parse(l) as { prompt: { text?: string }[] }).prompt.map((b) => b.text ?? "").join(""))
		.filter((p) => p.includes(text) && !p.startsWith("You name threads."));

async function eventsOf(id: string): Promise<CanonicalEvent[]> {
	const found = await (await db()).investigationEvent.findMany({ where: { investigationId: id }, orderBy: { seq: "asc" } });
	return found.map((r) => JSON.parse(r.event) as CanonicalEvent);
}

const said = async (id: string, text: string) =>
	(await eventsOf(id)).flatMap((e) => (e.kind === "operator_message" && e.text === text ? [e] : []));

const shown = (id: string) => pl.api<{ status: string; resumable: boolean }>(threadPath(id));

const ended = (id: string) =>
	eventually(
		() => row(id),
		(r) => !["pending", "running"].includes(r.status) && r.liveTurn === null,
		"the turn to end",
		WAIT,
	);

const post = (id: string, text: string, choice: Record<string, unknown> = {}) =>
	pl.fetchAs("POST", `${threadPath(id)}/messages`, { text, mode: "queue", ...choice });

/** The one prompt that carried `text`, once the turn it started has ended. */
async function promptFor(id: string, text: string): Promise<string> {
	await eventually(async () => promptsWith(text).length, (n) => n > 0, "the agent to get the message", WAIT);
	await ended(id);
	const prompts = promptsWith(text);
	expect(prompts).toHaveLength(1);
	return prompts[0] as string;
}

async function send(id: string, choice: Record<string, unknown> = {}) {
	const text = `Carry on PL-NEXT-${randomUUID()}`;
	expect((await post(id, text, choice)).status).toBe(202);
	return { text, prompt: await promptFor(id, text) };
}

function expectRecord(prompt: string, folder: string) {
	for (const part of [TASK, STEP, RESULT, folder]) expect(prompt).toContain(part);
}

async function service<T>(path: string, name: string): Promise<T> {
	const module = (await import(path)) as Record<string, unknown>;
	const found = pl.resolve<T>(module[name]);
	if (!found) throw new Error(`no ${name}`);
	return found;
}

describe("POST /threads/{id}/subagents/{sessionId}/continue", () => {
	it("makes an idle fork with the sub-agent's title and the source's project, agent, model, effort and level, starting and prompting nothing", async () => {
		const { source, projectId } = await withSubagent({
			state: "completed",
			result: true,
			source: { model: "claude-sonnet-5-5", effort: "low", accessLevel: "auto" },
		});
		const prompted = logged("prompts.jsonl");
		const opened = logged("opens.jsonl");

		const id = await idle(source.id);
		await pl.tick();
		await new Promise((r) => setTimeout(r, 1_500));

		expect(id).not.toBe(source.id);
		expect(await row(id)).toMatchObject({
			status: "completed",
			parentId: source.id,
			rootId: null,
			depth: 0,
			role: "fork",
			title: "Pool",
			repositoryId: projectId,
			harness: "claude-code",
			agentInstance: null,
			model: "claude-sonnet-5-5",
			effort: "low",
			accessLevel: "auto",
			workspace: null,
			startedAt: null,
		});
		const job = await (await db()).job.findUnique({ where: { investigationId: id } });
		expect(["pending", "running"]).not.toContain(job?.status);
		expect(await (await db()).threadMessage.count({ where: { toId: id } })).toBe(0);
		expect((await eventsOf(id)).filter((e) => e.kind === "message_queued")).toEqual([]);
		expect(logged("prompts.jsonl")).toEqual(prompted);
		expect(logged("opens.jsonl")).toEqual(opened);
		expect((await shown(id)).resumable).toBe(true);
	});

	it.each([
		{ name: "adds the returned result once, last", saidLast: false },
		{ name: "does not repeat a result its last step already said", saidLast: true },
	])("records the task from the source, then the steps and tool results in order with no ask, and $name", async ({ saidLast }) => {
		const { source } = await withSubagent({ state: "completed", result: true, saidLast });

		const events = await eventsOf(await idle(source.id));

		expect(events.map((e) => e.kind)).toEqual(["operator_message", "agent_step", "tool_result", "agent_step"]);
		expect(events.map((e) => ("path" in e ? e.path : null))).toEqual([[], [], [], []]);
		expect(events[0]).toMatchObject({ text: TASK, origin: { kind: "thread", id: source.id } });
		expect(events[1]).toMatchObject({ text: STEP });
		expect(events[2]).toMatchObject({ result: { toolCallId: "sub-call", preview: TOOL_OUTPUT } });
		expect(events[3]).toMatchObject({ text: RESULT });
		expect(JSON.stringify(events)).not.toContain(ASK);
		expect(JSON.stringify(events)).not.toContain("PL-PARENT");
	});

	const DENIED = `No evidence of ${RESULT}`;
	const RULED_OUT = `We ruled out ${RESULT}; the cause is elsewhere.`;

	it.each([
		{
			name: "an earlier step only contains its text",
			shape: { earlier: DENIED },
			kinds: ["operator_message", "agent_step", "agent_step", "tool_result", "agent_step"],
			texts: [TASK, DENIED, STEP, RESULT],
		},
		{
			name: "its last step only contains its text in a different sentence",
			shape: { last: RULED_OUT },
			kinds: ["operator_message", "agent_step", "tool_result", "agent_step", "agent_step"],
			texts: [TASK, STEP, RULED_OUT, RESULT],
		},
	])("ends the record with the returned result when $name", async ({ shape, kinds, texts }) => {
		const { source } = await withSubagent({ state: "completed", result: true, ...shape });

		const events = await eventsOf(await idle(source.id));

		expect(events.map((e) => e.kind)).toEqual(kinds);
		expect(events.flatMap((e) => ("text" in e ? [e.text] : []))).toEqual(texts);
	});

	it("does not repeat a result stored cut when the last step holds its full text", async () => {
		const full = `${RESULT} across every retry of the nightly job`;
		const { source } = await withSubagent({ state: "completed", result: true, preview: `${full.slice(0, RESULT.length + 8)}…`, last: full });

		const events = await eventsOf(await idle(source.id));

		expect(events.map((e) => e.kind)).toEqual(["operator_message", "agent_step", "tool_result", "agent_step"]);
		expect(events.flatMap((e) => ("text" in e ? [e.text] : []))).toEqual([TASK, STEP, full]);
	});

	it("keeps what a sub-agent started by another sub-agent returned, and nothing its callers said", async () => {
		const { source } = await withSubagent({ state: "completed", result: true, nested: true });

		const id = await idle(source.id);

		const events = await eventsOf(id);
		// Soft, so one run shows both the record and what the first message carries.
		expect.soft(events.map((e) => e.kind)).toEqual(["operator_message", "agent_step", "tool_result", "agent_step"]);
		expect.soft(events.map((e) => ("path" in e ? e.path : null))).toEqual([[], [], [], []]);
		expect(events[0]).toMatchObject({ text: TASK });
		expect(events[1]).toMatchObject({ text: STEP });
		expect(events[2]).toMatchObject({ result: { toolCallId: "sub-call", preview: TOOL_OUTPUT } });
		expect.soft(events.at(-1)).toMatchObject({ kind: "agent_step", text: RESULT });
		for (const other of ["PL-PARENT", OUTER_SAID, OUTER_RESULT]) expect(JSON.stringify(events)).not.toContain(other);
		const { prompt } = await send(id);
		expect.soft(prompt).toContain(RESULT);
		expect.soft(prompt).not.toMatch(/not captured/i);
		for (const other of ["PL-PARENT", OUTER_SAID, OUTER_RESULT]) expect(prompt).not.toContain(other);
	});

	it("ends a calling sub-agent's record with its own returned result, not its helper's", async () => {
		const { source } = await withSubagent({ state: "completed", result: true, nested: true });

		const events = await eventsOf(await idle(source.id, OUTER));

		expect(events.at(-1)).toMatchObject({ kind: "agent_step", path: [], text: OUTER_RESULT });
	});

	it.each([
		{ name: "a completed one with no result: not captured", shape: { state: "completed" }, kinds: 3, says: /not captured/i },
		{ name: "a running one: still running", shape: { status: "running", state: "running" }, kinds: 3, says: /still running/i },
		{ name: "a capped one: its record was cut", shape: { state: "completed", result: true, capped: true }, kinds: 4, says: /Its record was cut/ },
	] as const)("the first message carries the record and says what is missing of $name", async ({ shape, kinds, says }) => {
		const { source, folder } = await withSubagent(shape);
		const id = await idle(source.id);
		expect(await eventsOf(id)).toHaveLength(kinds);

		const { prompt } = await send(id);

		for (const part of [TASK, STEP, folder]) expect(prompt).toContain(part);
		expect(prompt.includes(RESULT)).toBe("result" in shape);
		expect(prompt).toMatch(says);
	});

	it("the first message starts a turn carrying the text, task, step, result and folder in a workspace of its own, and a second one goes without the record", async () => {
		const { source, folder } = await withSubagent({ state: "completed", result: true });
		const id = await idle(source.id);

		const first = await send(id);

		expect(first.prompt).toContain(first.text);
		for (const part of [TASK, STEP, RESULT, folder]) expect(first.prompt).toContain(part);
		const made = await row(id);
		expect(made.status).toBe("completed");
		const cwd = (JSON.parse(made.workspace ?? "null") as { cwd: string } | null)?.cwd;
		expect(cwd).toEqual(expect.any(String));
		expect(cwd).not.toBe(folder);

		const second = await send(id);

		expect(second.prompt).toContain(second.text);
		for (const part of [TASK, STEP, RESULT, folder]) expect(second.prompt).not.toContain(part);
	});

	it.each([
		{ name: "completed", shape: { state: "completed", result: true } },
		{ name: "still running", shape: { status: "running", state: "running" } },
	] as const)("leaves the source thread, its events, sub-agent row and job untouched while the sub-agent is $name", async ({ shape }) => {
		const { source } = await withSubagent(shape);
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

		await idle(source.id);

		expect(await snapshot()).toEqual(before);
	});

	it("answers 404 for a sub-agent that thread does not have, and makes no thread", async () => {
		const { source } = await withSubagent({ state: "completed" });
		const other = await thread();
		const count = await (await db()).investigation.count();

		expect((await continueIt(source.id, "sub-missing")).status).toBe(404);
		expect((await continueIt(other.id, SUB)).status).toBe(404);
		expect(await (await db()).investigation.count()).toBe(count);
	});
});

describe("an idle continued thread", () => {
	async function made(source: Record<string, unknown> = {}) {
		const from = await withSubagent({ state: "completed", result: true, source });
		return { ...from, id: await idle(from.source.id) };
	}

	it("is the only workspace-less, never-started completed thread that takes a follow-up: one that just looks like it is refused", async () => {
		const { id: copy } = await made();
		// A thread with no run that never started, then marked completed by hand.
		const other = await thread({ status: "pending", lastTurnOutcome: null });
		expect((await pl.fetchAs("PATCH", `${threadPath(other.id)}/status`, { status: "completed" })).status).toBe(200);
		for (const id of [copy, other.id])
			expect(await row(id)).toMatchObject({ status: "completed", workspace: null, startedAt: null });
		const resume = ({ resumable, resumeBlockedReason }: { resumable: boolean; resumeBlockedReason: string | null }) => ({
			resumable,
			resumeBlockedReason,
		});
		type Shown = Parameters<typeof resume>[0] & { id: string };
		const one = async (id: string) => resume(await pl.api<Shown>(threadPath(id)));
		const listed = async (id: string) => {
			const found = (await pl.api<{ data: Shown[] }>(`${THREAD_RECORDS_PATH}?limit=100`)).data.find((t) => t.id === id);
			return found && resume(found);
		};
		const takes = { resumable: true, resumeBlockedReason: null };
		const refused = { resumable: false, resumeBlockedReason: "No workspace to continue in" };

		expect(await one(copy)).toEqual(takes);
		expect(await listed(copy)).toEqual(takes);

		// Soft, so one run reports every surface that lets the look-alike through.
		expect.soft(await one(other.id)).toEqual(refused);
		expect.soft(await listed(other.id)).toEqual(refused);

		const refusal = async (res: Response) => ({
			status: res.status,
			message: ((await res.json()) as { message?: string }).message,
		});
		const conflict = { status: 409, message: "No workspace to continue in" };
		const stored = async () => ({
			status: (await row(other.id)).status,
			jobs: await (await db()).job.count({ where: { investigationId: other.id } }),
			events: (await eventsOf(other.id)).length,
		});
		const before = await stored();

		expect.soft(await refusal(await pl.fetchAs("GET", `${threadPath(other.id)}/handoff`, undefined))).toEqual(conflict);
		expect.soft(await refusal(await post(other.id, `Carry on PL-OTHER-${randomUUID()}`))).toEqual(conflict);
		await pl.tick();
		expect.soft(await stored()).toEqual(before);
		expect(before).toEqual({ status: "completed", jobs: 0, events: 0 });
		// Lets a turn that did start finish before the next test clears the database.
		await ended(other.id);
	});

	it("has a start time from its first turn, which a second message leaves as it was", async () => {
		const { id } = await made();
		expect((await row(id)).startedAt).toBeNull();

		const sentAt = Date.now();
		await send(id);
		const endedAt = Date.now();

		const { startedAt } = await row(id);
		expect(startedAt).toEqual(expect.any(Date));
		expect(startedAt?.getTime()).toBeGreaterThanOrEqual(sentAt);
		expect(startedAt?.getTime()).toBeLessThanOrEqual(endedAt);

		await send(id);

		expect((await row(id)).startedAt).toEqual(startedAt);
	});

	it("lists as active and seen, neither working nor waiting for you", async () => {
		const { id } = await made();

		expect(await feedRow(id)).toMatchObject({ section: "active", unseen: false });
		expect((await feed()).counts).toMatchObject({ needs: 0, working: 0 });
	});

	it("archives, un-archives, settles and un-settles before any message, then takes its first one", async () => {
		const { id, folder } = await made();
		const listed = async () => [
			rows(await feed()).some((t) => t.id === id),
			rows(await feed("&archived=true")).some((t) => t.id === id),
		];
		const act = (name: string, body: unknown) => pl.api(`${threadPath(id)}/${name}`, { method: "POST", body });

		await act("archive", { on: true });
		expect(await listed()).toEqual([false, true]);
		await act("archive", { on: false });
		expect(await listed()).toEqual([true, false]);
		await act("settle", { settled: true });
		expect((await feedRow(id)).section).toBe("settled");
		await act("settle", { settled: false });
		expect((await feedRow(id)).section).toBe("active");

		expectRecord((await send(id)).prompt, folder);
	});

	it("survives a restart still idle, then takes its first message", async () => {
		const { id, folder } = await made();

		await pl.stop();
		await pl.boot();

		expect(await row(id)).toMatchObject({ status: "completed", workspace: null, startedAt: null });
		expect((await shown(id)).resumable).toBe(true);
		expectRecord((await send(id)).prompt, folder);
	});

	it("still carries the task, step, result and folder after its source thread is deleted", async () => {
		const { id, folder, source } = await made();
		const investigations = await service<InvestigationsService>(
			"../../src/modules/investigations/investigations.service.js",
			"InvestigationsService",
		);

		expect(await investigations.delete(source.id)).toBe(true);

		expectRecord((await send(id)).prompt, folder);
	});

	it("starts its first turn, with the record, on another thread's pl_thread_send, delivered once", async () => {
		const { id, folder, source } = await made({ accessLevel: "full-access" });
		const call = await toolClient(pl, source.id);
		const text = `PL-PEER-${randomUUID()}`;

		expect((await call("pl_thread_send", { to: id, text, requestId: randomUUID() })).isError).toBe(false);
		const tree = await service<ThreadTreeService>("../../src/modules/thread-tree/thread-tree.service.js", "ThreadTreeService");
		await tree.tick();

		expectRecord(await promptFor(id, text), folder);
		await tree.tick();
		await ended(id);
		expect((await said(id, text)).map((e) => [e.delivered, e.origin?.id])).toEqual([[true, source.id]]);
		expect(promptsWith(text)).toHaveLength(1);
		const sent = await (await db()).threadMessage.findMany({ where: { toId: id } });
		expect(sent.map((m) => m.state)).toEqual(["delivered"]);
	});

	it("starts its first turn, with the record, on a cron job's fire, delivered once", async () => {
		const { id, folder } = await made();
		const text = `PL-CRON-${randomUUID()}`;
		const now = new Date();
		const job = await (await db()).cronJob.create({
			data: { investigationId: id, name: "nightly check", schedule: "0 0 1 1 *", prompt: text, recurring: true, nextAt: now },
		});
		const cron = await service<CronService>("../../src/modules/cron/cron.service.js", "CronService");
		const lifecycle = await service<SessionLifecycleService>("../../src/modules/wakes/session-lifecycle.service.js", "SessionLifecycleService");
		const pass = async () => {
			await cron.tick(now);
			await lifecycle.process(now);
			await pl.tick();
		};

		await pass();

		expectRecord(await promptFor(id, text), folder);
		await pass();
		await ended(id);
		expect((await said(id, text)).map((e) => [e.delivered, e.origin])).toEqual([
			[true, { kind: "schedule", id: job.id, name: "nightly check" }],
		]);
		expect(promptsWith(text)).toHaveLength(1);
	});

	it("opens on an agent login that cannot run, refuses the message, and takes it with the record once the login is gone", async () => {
		const missing = "clunknowninstance12345678";
		const { id, folder } = await made({ agentInstance: missing });
		expect((await row(id)).agentInstance).toBe(missing);
		const events = await eventsOf(id);

		const refused = await answer(await post(id, "PL-REFUSED"));

		expect(refused).toMatchObject({
			status: 412,
			body: { message: `Agent instance ${missing} does not exist. Choose another agent in Settings → Agents.` },
		});
		expect(await eventsOf(id)).toEqual(events);
		expect(promptsWith("PL-REFUSED")).toEqual([]);
		expect((await shown(id)).resumable).toBe(true);
		expect((await row(id)).startedAt).toBeNull();
		await (await db()).investigation.update({ where: { id }, data: { agentInstance: null } });
		expectRecord((await send(id)).prompt, folder);
	});

	it("takes the message again, still with the record, after an agent that exits on every opening", async () => {
		const { id, folder } = await made();
		setFakeCapability("exitOnEveryOpen", true, pl.fakeState);
		try {
			expect((await post(id, "PL-LOST")).status).toBe(202);
			const cut = await eventually(
				() => row(id),
				(r) => !!r.error?.startsWith("Not resumed: ") && r.liveTurn === null,
				"the start to be left cut",
				WAIT,
			);
			expect([cut.error, cut.cutCause]).toEqual([
				"Not resumed: Claude Code exited while opening its session 4 times, so PrismaLens stopped trying.",
				"agent_exit",
			]);
		} finally {
			setFakeCapability("exitOnEveryOpen", false, pl.fakeState);
		}

		expect((await shown(id)).resumable).toBe(true);
		expect((await row(id)).startedAt).toBeNull();
		expectRecord((await send(id)).prompt, folder);
	}, 90_000);

	it("runs its first turn on the model and effort that message names", async () => {
		const bin = join(pl.workspace, "harness-bin");
		installFakeAgent(bin, { session: "session-boundaries", stateDir: pl.fakeState, mcp: true });
		try {
			const { id, folder } = await made({ model: "claude-sonnet-5-5", effort: "low" });

			const { prompt } = await send(id, { model: "claude-opus-5-5", effort: "high" });

			expectRecord(prompt, folder);
			const ran = await row(id);
			expect(ran).toMatchObject({ status: "completed", model: "claude-opus-5-5", effort: "high" });
			const set = logged("config.jsonl")
				.map((l) => JSON.parse(l) as { sessionId: string; configId: string; value: string })
				.filter((c) => c.sessionId === ran.acpSessionId)
				.map((c) => [c.configId, c.value]);
			expect(set).toContainEqual(["model", "claude-opus-5-5"]);
			expect(set).toContainEqual(["effort", "high"]);
		} finally {
			installFakeAgent(bin, { session: "success", stateDir: pl.fakeState, mcp: true });
		}
	});
});
