// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A stop reaches the turn it was asked for and no other, whatever starts or ends while it lands.
 * Each case holds the app at the one step the other side has to run in, on real SQLite.
 */
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";
import { afterNextThreadRead, aroundNextLineHold, aroundNextStopMark, captureSends, pretendCancelReaches, readThreadRow, readWaitsOf, runThreadTreePass, setRunningTurn } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 20_000 }); // a stop waits up to 5 s for a slow turn; 3x the slowest (#1154)

const pl = new ScenarioApp();
const { project, thread, set, call } = threadKit(pl);

let shared: string;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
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
const turn = (id: string, turnId: string, status = "running") => setRunningTurn(pl, id, turnId, status);
const row = async (id: string) => {
	const { status, stopRequestedAt } = await readThreadRow(pl, id);
	return { status, stopRequestedAt };
};
const lineOf = (text: string, id: string) =>
	text.split("\n").find((l) => l.includes(short(id)));
const stop = (from: string, id: string) =>
	call(from, "pl_thread_stop", { requestId: `stop-${randomUUID()}`, threads: [id] });

describe("A turn that ends while its stop lands", () => {
	it("Given the stopped turn ends and a newer one starts before the answer, Then it reads `stopped`, not `stopping`", async () => {
		const me = await running("Caller");
		const child = await running("Child", { parentId: me });
		await turn(child, "turn-meant");
		aroundNextStopMark(pl, async (mark) => {
			const marked = await mark();
			await set(child, { stopRequestedAt: null });
			await turn(child, "turn-newer");
			return marked;
		});
		pretendCancelReaches(pl);

		const out = await stop(me, child);

		expect(lineOf(out.text, child)).toBe(`- stopped · ${short(child)} "Child" /threads/${child}`);
		expect(await row(child)).toEqual({ status: "running", stopRequestedAt: null });
	});
});

describe("A stop asked twice", () => {
	it("Given the turn has not ended yet, Then the time of the first stop is kept", async () => {
		const child = await running("Child");
		await turn(child, "turn-meant");
		pretendCancelReaches(pl);
		await pl.api(`${threadPath(child)}/cancel`, { method: "POST" });
		const first = (await row(child)).stopRequestedAt;
		if (!first) throw new Error("the first Stop was not recorded");
		await new Promise((r) => setTimeout(r, 20));
		await pl.api(`${threadPath(child)}/cancel`, { method: "POST" });
		expect((await row(child)).stopRequestedAt).toEqual(first);
	});
});

describe("A thread stopped while it registers a wait", () => {
	it("Given the stop lands between the wait's read and its write, Then no wait is kept and nothing is sent to the stopped thread", async () => {
		const me = await running("Waiter");
		await turn(me, "turn-waiting");
		const other = await running("Other");
		const sent = captureSends(pl);
		afterNextThreadRead(pl, () => pl.api(`${threadPath(me)}/cancel`, { method: "POST" }));

		const out = await call(me, "pl_thread_wait", { threads: [other] });

		expect(out.text).toContain("This thread was stopped, so it waits for nothing.");
		expect((await row(me)).status).toBe("cancelled");
		expect(await readWaitsOf(pl, me)).toEqual([]);
		await set(other, { status: "completed", completedAt: new Date(), lastActivityAt: new Date() });
		await runThreadTreePass(pl);
		await runThreadTreePass(pl);
		expect(sent.mock.calls.filter(([to]) => to === me)).toEqual([]);
	});

	it.each([
		["running", "its Stop is marked"],
		["pending", "its job is taken back"],
	])("Given a wait made on a %s turn after its line is held and before %s, Then the Stop ends it and nothing is sent to the stopped thread", async (status) => {
		const me = await thread("Waiter", { repositoryId: shared, status });
		await turn(me, "turn-waiting", status);
		const other = await running("Other");
		const sent = captureSends(pl);
		let answer = "";
		aroundNextLineHold(pl, async (hold) => {
			const held = await hold();
			answer = (await call(me, "pl_thread_wait", { threads: [other] })).text;
			return held;
		});

		await pl.api(`${threadPath(me)}/cancel`, { method: "POST" });

		expect(answer).toContain("Waiting for 1 thread.");
		expect((await row(me)).status).toBe("cancelled");
		expect(await readWaitsOf(pl, me)).toEqual([]);
		await set(other, { status: "completed", completedAt: new Date(), lastActivityAt: new Date() });
		await runThreadTreePass(pl);
		await runThreadTreePass(pl);
		expect(sent.mock.calls.filter(([to]) => to === me)).toEqual([]);
	});
});
