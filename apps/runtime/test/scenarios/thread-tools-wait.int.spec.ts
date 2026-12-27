// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a thread waits for others: PrismaLens keeps the wait and sends one message when a thread
 * changes. A connected app, which nothing can be sent to, has its call held instead. Real SQLite and
 * the thread tick; no agent runs, so what the waiter is sent is read at the dispatcher.
 */
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/wire/thread-paths";
import { executeTool } from "../../src/integrations/harness/index.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DispatchService } from "../../src/threads/dispatch/dispatch.service.js";
import type { ThreadRunsService } from "../../src/threads/runs/thread-runs.service.js";
import type { ThreadCaller } from "../../src/threads/tools/caller.js";
import type { ThreadTools } from "../../src/threads/tools/thread-tools.service.js";
import type { ThreadTreeService } from "../../src/threads/tree/thread-tree.service.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 15_000 }); // a booted app with real SQLite; 3x the slowest, at least 5 s (#1154)

const pl = new ScenarioApp();
const { events, project, thread, set, call } = threadKit(pl);
const DAY = 24 * 60 * 60_000;

let shared: string;
let dispatch: DispatchService;
let threadRuns: ThreadRunsService;
let tree: ThreadTreeService;
let tools: ThreadTools;
/** What each thread was sent, in order. */
let sent: { to: string; text: string }[] = [];

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
	const { DispatchService } = await import("../../src/threads/dispatch/dispatch.service.js");
	const { ThreadRunsService } = await import("../../src/threads/runs/thread-runs.service.js");
	const { ThreadTreeService } = await import("../../src/threads/tree/thread-tree.service.js");
	const { ThreadTools } = await import("../../src/threads/tools/thread-tools.service.js");
	dispatch = pl.resolve<DispatchService>(DispatchService) as DispatchService;
	threadRuns = pl.resolve<ThreadRunsService>(ThreadRunsService) as ThreadRunsService;
	tree = pl.resolve<ThreadTreeService>(ThreadTreeService) as ThreadTreeService;
	tools = pl.resolve<ThreadTools>(ThreadTools) as ThreadTools;
}, 120_000);

beforeEach(async () => {
	await (await pl.prisma()).threadWait.deleteMany();
	sent = [];
	vi.spyOn(dispatch, "sendMessage").mockImplementation(async (to, said) => {
		sent.push({ to, text: said.text });
		return "queued";
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const running = (title: string, data: Record<string, unknown> = {}) =>
	thread(title, { repositoryId: shared, status: "running", ...data });
/** One whole pass of the thread tick after now: one already under way may have passed the waits. */
const tick = async () => {
	await tree.tick();
	await tree.tick();
};
const toWaiter = (id: string) => sent.filter((s) => s.to === id).map((s) => s.text);
const waits = async (waiterId: string) =>
	(await (await pl.prisma()).threadWait.findMany({ where: { waiterId } })).map((w) => w.targetId);
const end = (id: string, status = "completed") =>
	set(id, { status, completedAt: new Date(), lastActivityAt: new Date() });

describe("A thread waits", () => {
	it("Given two running threads, When one ends, Then the waiter gets one message naming it, and the other is still waited for", async () => {
		const me = await running("Waiter");
		const [a, b] = [await running("Alpha"), await running("Beta")];
		const out = await call(me, "pl_thread_wait", { threads: [a, b] });
		expect(out.text.split("\n")[0]).toBe(
			"Waiting for 2 threads. PrismaLens sends you a message when one changes, so don't poll:",
		);
		await tick();
		expect(toWaiter(me)).toEqual([]);

		await end(a);
		await tick();
		await tick();
		const [told, ...more] = toWaiter(me);
		expect(more).toEqual([]);
		const lines = told?.split("\n");
		expect(lines?.[0]).toBe("[PrismaLens] A thread you wait for changed:");
		expect(lines?.[1]).toMatch(new RegExp(`^- ${short(a)} "Alpha" · done since .* · /threads/${a}$`));
		expect(lines?.[2]).toBe("You still wait for 1 thread; the next change comes as a message too. Read one with pl_thread_read.");
		expect(await waits(me)).toEqual([b]);
	});

	it.each([
		["asks the user something", { awaitingApprovalAt: "now" }, "approval"],
		["was cut", { status: "completed", cutTurnId: "t1", cutCause: "restart" }, "interrupted"],
		["fails", { status: "failed", error: "The agent crashed." }, "failed"],
		["is stopped", { status: "cancelled" }, "stopped"],
	])("Given a thread it waits for %s, Then the message says so", async (_name, data, status) => {
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		const now = new Date();
		await set(other, "status" in data ? { ...data, completedAt: now } : { awaitingApprovalAt: now });
		await tick();
		expect(toWaiter(me)).toHaveLength(1);
		expect(toWaiter(me)[0]).toContain(`${short(other)} "Other" · ${status} since `);
	});

	it("Given a thread that asked the user, Then the waiter is told once and still waits, and hears when it ends", async () => {
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		await set(other, { awaitingApprovalAt: new Date() });
		await tick();
		expect(toWaiter(me)).toHaveLength(1);
		expect(toWaiter(me)[0]).toContain("\nYou still wait for 1 thread; the next change comes as a message too. Read one");
		await set(other, { title: "Other, renamed" });
		await tick();
		expect(toWaiter(me)).toHaveLength(1);

		await end(other);
		await set(other, { awaitingApprovalAt: null });
		await tick();
		expect(toWaiter(me)).toHaveLength(2);
		expect(toWaiter(me)[1]).toContain(`${short(other)} "Other, renamed" · done since `);
		expect(toWaiter(me)[1]).toContain("\nYou wait for no thread any more. Read one");
		expect(await waits(me)).toEqual([]);
	});

	describe("Given a thread with no record for a while", () => {
		const MIN = 60_000;
		const begun = { kind: "turn_input", inputId: "i1", attempt: 1, chars: 4, partKinds: ["text"] };
		const step = (minutes: number, calls: object[]) => ({
			kind: "agent_step",
			text: "",
			ts: new Date(Date.now() - minutes * MIN).toISOString(),
			toolCalls: calls,
		});
		const suite = { toolCallId: "t1", name: "pnpm test", args: { command: "pnpm test" } };
		const quick = { toolCallId: "t2", name: "ls", args: {} };
		const result = (toolCallId: string) => ({ kind: "tool_result", result: { toolCallId, name: "x", ok: true } });
		/** Waited for since an hour ago, as if the wait began before all of this. */
		async function waitedFor(minutes: number, record: object[]) {
			const me = await running("Waiter");
			const other = await running("Other", { lastActivityAt: new Date(Date.now() - minutes * MIN) });
			await events(other, record.map((event, seq) => ({ seq, event })));
			await (await pl.prisma()).threadWait.create({
				data: { waiterId: me, targetId: other, createdAt: new Date(Date.now() - 60 * MIN) },
			});
			await tick();
			return { me, other, told: toWaiter(me) };
		}

		it("whose command still runs, Then it counts as working, and reading it names the command", async () => {
			const { me, other, told } = await waitedFor(6, [begun, step(6, [suite]), step(6, [quick]), result("t2")]);
			expect(told).toEqual([]);
			expect((await call(me, "pl_thread_read", { thread: other })).text).toContain(": a step has run for 6 min: pnpm test · ");
		});

		it("whose command has run for over 30 minutes, Then the waiter is told once, with the command, and still waits", async () => {
			const { me, other, told } = await waitedFor(31, [begun, step(31, [suite])]);
			expect(told).toHaveLength(1);
			expect(told[0]).toContain(`${short(other)} "Other" · working since `);
			expect(told[0]).toContain(": a step has run for 31 min: pnpm test · ");
			await set(other, { title: "Renamed" });
			await tick();
			expect(toWaiter(me)).toHaveLength(1);
			expect(await waits(me)).toEqual([other]);
		});

		it.each([
			["whose command has ended", [begun, step(6, [suite]), result("t1")]],
			["whose open command is of an earlier, cut turn", [begun, step(20, [suite]), { ...begun, attempt: 2 }]],
		])("%s, Then the waiter is told after 5 minutes that its agent gives no sign", async (_name, record) => {
			const { me, other, told } = await waitedFor(6, record);
			expect(told).toHaveLength(1);
			expect(told[0]).toContain(": no sign from its agent for 6 min · ");
			expect(await waits(me)).toEqual([other]);
		});
	});

	it("Given a thread that asked the user before the wait, Then the answer says so and no message repeats it", async () => {
		const me = await running("Waiter");
		const other = await running("Other", { awaitingApprovalAt: new Date(Date.now() - 1_000) });
		const out = await call(me, "pl_thread_wait", { threads: [other] });
		expect(out.text.split("\n")[1]).toMatch(new RegExp(`^- ${short(other)} "Other" · approval since `));
		await set(other, { title: "Other, renamed" });
		await tick();
		expect(toWaiter(me)).toEqual([]);
		expect(await waits(me)).toEqual([other]);
	});

	it("Given a cut turn, Then the message says its words may already have been acted on", async () => {
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		await set(other, { status: "completed", cutTurnId: "t1", cutCause: "restart", completedAt: new Date() });
		await tick();
		expect(toWaiter(me)[0]).toContain(
			": PrismaLens restarted: its turn was cut, and what it was last told may already have been acted on · ",
		);
	});

	it("Given no names, Then all it started that aren't settled are waited for, and no one else's", async () => {
		const me = await running("Waiter");
		const mine = await running("Mine", { parentId: me });
		await thread("Settled", { repositoryId: shared, parentId: me, settledAt: new Date() });
		await running("Another");
		await call(me, "pl_thread_wait");
		expect(await waits(me)).toEqual([mine]);
	});

	it("Given one that has ended already, Then it is reported at once and not waited for", async () => {
		const me = await running("Waiter");
		const done = await thread("Done", { repositoryId: shared });
		const out = await call(me, "pl_thread_wait", { threads: [done] });
		const lines = out.text.split("\n");
		expect(lines[0]).toBe("Nothing to wait for: they have all ended.");
		expect(lines[1]).toBe("Already ended, so not waited for:");
		expect(lines[2]).toMatch(new RegExp(`^- ${short(done)} "Done" · done `));
		await tick();
		expect(toWaiter(me)).toEqual([]);
	});

	it("Given a thread it can't read, Then it is refused; next to one it can, the other is still waited for", async () => {
		const me = await running("Waiter");
		const theirs = await thread("Theirs", { repositoryId: await project("theirs"), status: "running" });
		expect((await call(me, "pl_thread_wait", { threads: [theirs] })).value).toMatchObject({ error: "not_found" });
		const other = await running("Other");
		const out = await call(me, "pl_thread_wait", { threads: [other, theirs] });
		expect(out.text).toContain(`\nNo thread "${theirs}" that you can read.`);
		expect(await waits(me)).toEqual([other]);
	});

	it("Given a thread it waits for leaves what it can read, Then it is told that it can't be read, and the wait ends", async () => {
		const me = await running("Waiter");
		const other = await running("Other", { parentId: me });
		await call(me, "pl_thread_wait", { threads: [other] });
		await set(other, { parentId: null, repositoryId: null });
		await tick();
		expect(toWaiter(me)[0]).toContain(`\n- ${short(other)} can no longer be read by this thread\n`);
		expect(await waits(me)).toEqual([]);
	});

	it("Given a waiter whose turn has ended, When the thread ends, Then the waiter is reopened with the message", async () => {
		vi.mocked(dispatch.sendMessage).mockResolvedValue(null);
		const resume = vi.spyOn(dispatch, "resumeThread").mockResolvedValue(true);
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		await end(me);
		await end(other);
		await tick();
		const calls = resume.mock.calls.filter(([id]) => id === me);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.[1].text).toContain(`${short(other)} "Other" · done since `);
		expect(await waits(me)).toEqual([]);
	});

	it("Given the message can't be taken yet, Then the wait stays and it is sent at a later tick, once", async () => {
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		await end(other);
		const real = vi.mocked(dispatch.sendMessage).getMockImplementation();
		vi.mocked(dispatch.sendMessage).mockResolvedValue(null);
		await tick();
		expect(await waits(me)).toEqual([other]);
		vi.mocked(dispatch.sendMessage).mockImplementation(real as never);
		await tick();
		await tick();
		expect(toWaiter(me)).toHaveLength(1);
		expect(await waits(me)).toEqual([]);
	});

	it("Given a thread it started fails while waited for, Then the wait's message is the only one: no stop notice follows", async () => {
		const me = await running("Waiter");
		const child = await running("Child", { parentId: me, rootId: me, depth: 1 });
		await call(me, "pl_thread_wait");
		await set(child, { status: "failed", error: "The agent crashed.", completedAt: new Date() });
		await tick();
		await tick();
		expect(toWaiter(me)).toHaveLength(1);
		expect(toWaiter(me)[0]).toContain("[PrismaLens] A thread you wait for changed:");
	});

	it("Given the user stops the waiter, Then its waits end and it is not told", async () => {
		const me = await running("Waiter");
		const other = await running("Other");
		await call(me, "pl_thread_wait", { threads: [other] });
		await pl.api(`${threadPath(me)}/cancel`, { method: "POST" });
		expect(await waits(me)).toEqual([]);
		await end(other);
		await tick();
		expect(toWaiter(me)).toEqual([]);
	});

	it("Given a wait months old, Then it is kept and still tells of the change", async () => {
		const me = await running("Waiter");
		const other = await running("Old");
		await (await pl.prisma()).threadWait.create({
			data: { waiterId: me, targetId: other, createdAt: new Date(Date.now() - 90 * DAY) },
		});
		await tick();
		expect(await waits(me)).toEqual([other]);

		await end(other);
		await tick();
		await tick();
		expect(toWaiter(me)).toHaveLength(1);
		expect(toWaiter(me)[0]).toContain(`${short(other)} "Old" · done since `);
	});

	it("Given more than 1,000 threads, Then a listing looks at all of them", async () => {
		const me = await running("Waiter");
		await (await pl.prisma()).thread.createMany({
			data: Array.from({ length: 1_001 }, (_, i) => ({ status: "completed", title: `Bulk ${i}`, repositoryId: shared })),
		});

		const out = await call(me, "pl_thread_list", {});

		expect(out.text).not.toContain("were looked at");
		await (await pl.prisma()).thread.deleteMany({ where: { title: { startsWith: "Bulk " } } });
	}, 30_000);

	it("Given 51 open threads it started, Then it waits for every one", async () => {
		const me = await running("Waiter");
		const started: string[] = [];
		for (let n = 0; n < 51; n++) started.push(await running(`Started ${n}`, { parentId: me }));

		const out = await call(me, "pl_thread_wait", {});

		expect(out.text.split("\n")[0]).toContain("Waiting for 51 threads.");
		expect((await waits(me)).sort()).toEqual(started.sort());
	});
});

describe("A connected app waits", () => {
	const mark = `app:${randomUUID()}`;
	/** An app that may see one project, whose limits a test sets. */
	const app = (over: Partial<ThreadCaller> = {}): ThreadCaller => ({
		audience: "outside",
		id: mark,
		visible: async () => ({ repositoryId: shared }),
		mine: async () => ({ triggerReason: mark }),
		projects: async () => ({ id: shared }),
		check: async () => null,
		level: async () => "supervised",
		room: async () => ({ running: 0, limit: 4 }),
		link: (path) => `http://localhost:3000${path}`,
		stopper: async () => ({ by: "app", id: "one", name: "One" }),
		noteRead: async () => {},
		once: (_call, act) => act(async () => {}, null),
		...over,
	});
	const wait = (as: ThreadCaller, args: Record<string, unknown>, signal = new AbortController().signal) => {
		const tool = tools.outside(as).find((t) => t.name === "pl_thread_wait");
		return executeTool(tool as never, args, { runId: "", signal }).then((r) => r.output.split("\n").slice(1));
	};
	const cursorOf = (lines: string[]) =>
		lines.find((l) => l.startsWith("Call again with `cursor`"))?.match(/"([^"]+)"/)?.[1] as string;
	/** Still held after what is under way has run. */
	const held = async (call: Promise<unknown>) =>
		(await Promise.race([call.then(() => "answered"), new Promise((r) => setTimeout(() => r("held"), 400))])) === "held";

	it("Given a running thread, Then the call is held until it changes, and the cursor keeps it from being told twice", async () => {
		const [a, b] = [await running("Alpha"), await running("Beta")];
		const first = wait(app(), { threads: [a, b] });
		expect(await held(first)).toBe(true);
		await end(a);
		const told = await first;
		expect(told[0]).toBe("1 thread changed:");
		expect(told[1]).toMatch(new RegExp(`^- ${short(a)} "Alpha" · done since .* · project .* · http://localhost:3000/threads/${a}$`));
		expect(told[2]).toBe("1 still working.");

		const next = wait(app(), { cursor: cursorOf(told) });
		expect(await held(next)).toBe(true);
		await end(b);
		const last = await next;
		expect(last[0]).toBe("1 thread changed:");
		expect(last[1]).toContain(`${short(b)} "Beta" · done since `);
		expect(last[2]).toBe("None of them does more by itself.");
	});

	it("Given nothing changes for the time a call is held, Then it answers with a cursor instead of hanging", async () => {
		const a = await running("Alpha");
		let looked = () => {};
		const read = new Promise<void>((done) => {
			looked = done;
		});
		const as = app({
			check: async (_action, target) => {
				if (target) looked();
				return null;
			},
		});
		const call = wait(as, { threads: [a] });
		await read;
		const later = Date.now() + 50_000;
		vi.spyOn(Date, "now").mockImplementation(() => later);
		await set(a, { title: "Alpha, renamed" });
		const lines = await call;
		expect(lines.slice(0, 2)).toEqual(["Nothing new yet.", "1 still working."]);
		expect(cursorOf(lines)).toMatch(/^w[0-9a-f]{10}$/);
	});

	it("Given the app is disconnected mid-wait, Then the call ends at once", async () => {
		const stop = new AbortController();
		const call = wait(app(), { threads: [await running("Alpha")] }, stop.signal);
		expect(await held(call)).toBe(true);
		const from = performance.now();
		stop.abort();
		expect(JSON.parse((await call).join("\n"))).toMatchObject({ error: "timeout", message: "The wait was ended." });
		// Well under the 10 s it looks again by itself.
		expect(performance.now() - from).toBeLessThan(5_000);
	});

	it("Given the app loses its access mid-wait, Then the next look answers with the refusal and names no thread", async () => {
		const a = await running("Alpha");
		let off = false;
		const as = app({
			check: async () => (off ? ({ failure: { error: "disabled", message: "This app is off.", next: "x" } } as never) : null),
		});
		const call = wait(as, { threads: [a] });
		expect(await held(call)).toBe(true);
		off = true;
		const from = performance.now();
		await end(a);
		const text = (await call).join("\n");
		expect(performance.now() - from).toBeLessThan(5_000);
		expect(JSON.parse(text)).toMatchObject({ error: "disabled", message: "This app is off." });
		expect(text).not.toContain("Alpha");
	});

	it("Given a cut turn, Then the answer says its words may already have been acted on", async () => {
		const a = await running("Alpha", { status: "completed", cutTurnId: "t1", cutCause: "restart" });
		expect((await wait(app(), { threads: [a] }))[1]).toContain(
			": PrismaLens restarted: its turn was cut, and what it was last told may already have been acted on · ",
		);
	});

	it("Given another app's cursor, Then it is not found", async () => {
		const lines = await wait(app(), { threads: [await running("Alpha", { awaitingApprovalAt: new Date() })] });
		const other = await wait(app({ id: "app:other" }), { cursor: cursorOf(lines) });
		expect(JSON.parse(other.join("\n"))).toMatchObject({ error: "not_found", message: "That cursor is no longer kept." });
	});

	it("Given a thread that is not the app's to see, Then it is not found and not held", async () => {
		const theirs = await thread("Theirs", { status: "running" });
		expect(JSON.parse((await wait(app(), { threads: [theirs] })).join("\n"))).toMatchObject({ error: "not_found" });
	});
});
