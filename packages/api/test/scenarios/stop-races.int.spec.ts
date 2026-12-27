// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A stop reaches the turn it was asked for and no other, whatever starts or ends while it lands.
 * Each case holds the app at the one step the other side has to run in, on real SQLite.
 */
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DispatchService } from "../../src/infrastructure/dispatch/dispatch.service.js";
import type { ThreadFacts } from "../../src/modules/thread-tools/thread-facts.service.js";
import type { ThreadTreeService } from "../../src/modules/thread-tree/thread-tree.service.js";
import { ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 20_000 }); // a stop waits up to 5 s for a slow turn; 3x the slowest (#1154)

const pl = new ScenarioApp();
const { project, thread, set, call } = threadKit(pl);

let shared: string;
let dispatch: DispatchService;
let facts: ThreadFacts;
let tree: ThreadTreeService;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	await pl.api("/previews/message-queue", { method: "PUT", body: { on: true } });
	shared = await project("shared");
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const { ThreadFacts } = await import("../../src/modules/thread-tools/thread-facts.service.js");
	const { ThreadTreeService } = await import("../../src/modules/thread-tree/thread-tree.service.js");
	dispatch = pl.resolve<DispatchService>(DispatchService) as DispatchService;
	facts = pl.resolve<ThreadFacts>(ThreadFacts) as ThreadFacts;
	tree = pl.resolve<ThreadTreeService>(ThreadTreeService) as ThreadTreeService;
}, 120_000);

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const running = (title: string, data: Record<string, unknown> = {}) =>
	thread(title, { repositoryId: shared, status: "running", ...data });
/** The job that names the turn a thread runs now. */
async function turn(id: string, turnId: string): Promise<void> {
	const payload = JSON.stringify({ threadId: id, turn: { id: turnId } });
	await (await pl.prisma()).job.upsert({
		where: { threadId: id },
		create: { threadId: id, payload, status: "running", claimedAt: new Date() },
		update: { payload, status: "running", claimedAt: new Date() },
	});
}
const row = async (id: string) =>
	(await pl.prisma()).thread.findUniqueOrThrow({
		where: { id },
		select: { status: true, stopRequestedAt: true },
	});
const jobStatus = async (id: string) =>
	(await (await pl.prisma()).job.findUniqueOrThrow({ where: { threadId: id } })).status;
const holds = async (id: string) =>
	(await pl.api<{ paused: unknown }>(`${threadPath(id)}/line`)).paused;
const lineOf = (text: string, id: string) =>
	text.split("\n").find((l) => l.includes(short(id)));
const stop = (from: string, id: string) =>
	call(from, "pl_thread_stop", { requestId: `stop-${randomUUID()}`, threads: [id] });

describe("A turn that ends while its stop lands", () => {
	it("Given a newer turn starts after the stop checked which one runs, Then the newer one keeps running, unmarked and with its line open", async () => {
		const me = await running("Caller");
		const child = await running("Child", { parentId: me });
		await turn(child, "turn-meant");
		const holdLine = dispatch.holdLine.bind(dispatch);
		const began = vi.spyOn(dispatch, "holdLine").mockImplementation(async (...args) => {
			await turn(child, "turn-newer");
			return holdLine(...args);
		});

		const out = await stop(me, child);

		expect(began).toHaveBeenCalledTimes(1);
		expect({ row: await row(child), job: await jobStatus(child), paused: await holds(child) }).toEqual({
			row: { status: "running", stopRequestedAt: null },
			job: "running",
			paused: null,
		});
		expect(lineOf(out.text, child)).toBe(
			`- skipped · ${short(child)} "Child" /threads/${child} · that turn has ended and a newer one runs`,
		);
	});

	it("Given the stopped turn ends and a newer one starts before the answer, Then it reads `stopped`, not `stopping`", async () => {
		const me = await running("Caller");
		const child = await running("Child", { parentId: me });
		await turn(child, "turn-meant");
		vi.spyOn(dispatch, "requestCancel").mockImplementation(async () => {
			await set(child, { status: "running", stopRequestedAt: null });
			await turn(child, "turn-newer");
			return 1;
		});

		const out = await stop(me, child);

		expect(lineOf(out.text, child)).toBe(`- stopped · ${short(child)} "Child" /threads/${child}`);
		expect(await row(child)).toEqual({ status: "running", stopRequestedAt: null });
	});
});

describe("A stop asked twice", () => {
	it("Given the turn has not ended yet, Then the time of the first stop is kept", async () => {
		const child = await running("Child");
		await turn(child, "turn-meant");
		vi.spyOn(dispatch, "requestCancel").mockResolvedValue(1);
		await pl.api(`${threadPath(child)}/cancel`, { method: "POST" });
		const first = (await row(child)).stopRequestedAt;
		await new Promise((r) => setTimeout(r, 20));
		await pl.api(`${threadPath(child)}/cancel`, { method: "POST" });
		expect(first).toBeInstanceOf(Date);
		expect((await row(child)).stopRequestedAt).toEqual(first);
	});
});

describe("A thread stopped while it registers a wait", () => {
	it("Given the stop lands between the wait's read and its write, Then no wait is kept and nothing is sent to the stopped thread", async () => {
		const me = await running("Waiter");
		await turn(me, "turn-waiting");
		const other = await running("Other");
		const sent = vi.spyOn(dispatch, "sendMessage").mockResolvedValue("queued");
		const byIds = facts.byIds.bind(facts);
		const read = vi.spyOn(facts, "byIds").mockImplementationOnce(async (...args) => {
			const got = await byIds(...args);
			await pl.api(`${threadPath(me)}/cancel`, { method: "POST" });
			return got;
		});

		await call(me, "pl_thread_wait", { threads: [other] });

		expect(read).toHaveBeenCalled();
		expect((await row(me)).status).toBe("cancelled");
		const db = await pl.prisma();
		expect(await db.threadWait.findMany({ where: { waiterId: me } })).toEqual([]);
		await set(other, { status: "completed", completedAt: new Date(), lastActivityAt: new Date() });
		await tree.tick();
		await tree.tick();
		expect(sent.mock.calls.filter(([to]) => to === me)).toEqual([]);
	});
});
