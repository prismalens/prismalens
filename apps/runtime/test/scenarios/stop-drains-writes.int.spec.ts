// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { setTimeout as sleep } from "node:timers/promises";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { appendRunEvents, appIsRunning, closeRunningApp, countAsLongRunning, disconnectDatabase, forgetClosedApp, holdDatabaseClient, onRunEvents, readJob, readThreadRow, textStoredOnce, watchDatabaseCalls, watchLogs, watchServerClose } from "./support/helpers-queue-stop.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 90_000 });

const STOPPING = "PrismaLens is stopping";
/** How long a database is watched: closing it takes a few ms once nothing holds the stop. */
const WATCH_MS = 500;
const pl = new ScenarioApp();
let thread = "";
/** Each round trip to the SQLite worker, by kind. */
let calls: string[] = [];
let warnings: string[] = [];
let errors: string[] = [];

const gates: (() => void)[] = [];
function gate() {
	let open = () => {};
	const opened = new Promise<void>((done) => {
		open = done;
	});
	gates.push(open);
	return { open, opened };
}

const closed = () => calls.includes("dispose");
/** What reached SQLite once it had closed. */
const afterClose = () => (closed() ? calls.slice(calls.indexOf("dispose") + 1) : ["never closed"]);

/** Which of `texts` the thread's record holds, read from the file itself. */
const stored = (...texts: string[]) =>
	texts.filter((text) => textStoredOnce(pl, text));

let seq = 50_000;
const step = (text: string): CanonicalEvent => ({
	kind: "agent_step",
	runId: thread,
	branchId: "probe",
	path: [],
	seq: ++seq,
	ts: new Date().toISOString(),
	text,
	toolCalls: [],
});
const append = (text: string) => appendRunEvents(pl, thread, [step(text)]);
const answer = (work: Promise<unknown>) =>
	work.then(
		() => "done",
		(error: Error) => error.message,
	);
/** Runs `work` as a listener of the append that holds `text`. */
const onAppend = (text: string, work: () => Promise<void>) =>
	onRunEvents(pl, async (_id, events) => {
		if (events.some((e) => e.kind === "agent_step" && e.text === text)) await work();
	});

/** Holds the append of `text` in a listener, which then runs `after`. */
async function hold(text: string, after: () => Promise<void> = async () => {}) {
	const entered = gate();
	const release = gate();
	onAppend(text, async () => {
		entered.open();
		await release.opened;
		await after();
	});
	const appended = answer(append(text));
	await entered.opened;
	return { release: release.open, appended };
}
/** Begins the stop, and returns once only the held append is left to end. */
async function beginStop() {
	const server = watchServerClose(pl);
	const stop = { ...closeRunningApp(pl), httpClose: server.spy };
	await server.closed;
	await sleep(WATCH_MS);
	return stop;
}
/** The app is closed: the next test starts a new one. */
async function settle() {
	await sleep(WATCH_MS);
	forgetClosedApp(pl);
}

beforeAll(async () => {
	await pl.boot();
	thread = await pl.startChat("say something short", "auto");
	await eventually(() => pl.api<{ status: string }>(threadPath(thread)), (t) => t.status === "completed", "the first run to end");
	await watchDatabaseCalls((kind) => calls.push(kind));
});
beforeEach(async () => {
	if (!appIsRunning(pl)) await pl.boot();
	calls = [];
	warnings = [];
	errors = [];
	await watchLogs(
		(message) => warnings.push(message),
		(message) => errors.push(message),
	);
});
afterEach(async () => {
	for (const open of gates.splice(0)) open();
	await pl.stop();
	vi.restoreAllMocks();
	// A database a late query reopened would look connected to the next start.
	await disconnectDatabase();
});
afterAll(() => pl.dispose());

describe("Stopping PrismaLens keeps what it accepted and takes nothing more", () => {
	it("Given an append whose listener still works, When PrismaLens stops, Then the database stays open until the listener's own append is stored, and an unrelated append is refused", async () => {
		let nested = "";
		const held = await hold("outer", async () => {
			nested = await answer(append("nested"));
		});
		const stop = await beginStop();
		expect(closed()).toBe(false);
		expect(warnings).toContain("Stopping once 1 thread write(s) under way have ended");
		expect(await answer(append("unrelated"))).toBe(STOPPING);

		held.release();
		await stop.ended;
		expect({ outer: await held.appended, nested }).toEqual({ outer: "done", nested: "done" });
		await settle();
		expect(afterClose()).toEqual([]);
		expect(stored("outer", "nested", "unrelated")).toEqual(["outer", "nested"]);
	});

	it("Given a nested append waiting behind other work, When PrismaLens stops, Then it is stored before the database closes", async () => {
		const ahead = gate();
		let line: Promise<unknown> = ahead.opened;
		const queued = gate();
		onAppend("queues", () => {
			const turn = line.then(() => append("from the queue")).then(() => undefined);
			line = turn;
			queued.open();
			return turn;
		});
		const appended = answer(append("queues"));
		await queued.opened;
		const stop = await beginStop();
		expect(closed()).toBe(false);

		ahead.open();
		await stop.ended;
		expect(await appended).toBe("done");
		await settle();
		expect(afterClose()).toEqual([]);
		expect(stored("queues", "from the queue")).toEqual(["queues", "from the queue"]);
	});

	it("Given PrismaLens has stopped, When late work appends, reads or opens a transaction, Then each is refused and the database stays closed", async () => {
		const go = gate();
		let forgotten: Promise<string> | undefined;
		onAppend("forgets", async () => {
			forgotten = go.opened.then(() => answer(append("forgotten")));
		});
		expect(await answer(append("forgets"))).toBe("done");
		const client = holdDatabaseClient(pl);
		const { ended } = await beginStop();
		await ended;

		go.open();
		expect(await forgotten).toBe(STOPPING);
		expect(await answer(append("late"))).toBe(STOPPING);
		expect(await answer(client.countThreads())).toContain(STOPPING);
		expect(await answer(client.countThreadsInTransaction())).toContain(STOPPING);
		await settle();
		expect(afterClose()).toEqual([]);
		expect(stored("forgets", "forgotten", "late")).toEqual(["forgets"]);
	});

	it("Given a stop asked for three times and once more after it, When it ends, Then the server and the database closed once each, and a new start appends", async () => {
		const held = await hold("before the restart");
		const stop = await beginStop();
		const second = stop.again();
		const third = stop.again();
		held.release();
		await Promise.all([stop.ended, second, third]);
		await stop.again();
		expect(stop.httpClose).toHaveBeenCalledTimes(1);
		await settle();
		expect(calls.filter((kind) => kind === "dispose")).toEqual(["dispose"]);
		expect(afterClose()).toEqual([]);

		await pl.boot();
		expect(await answer(append("after the restart"))).toBe("done");
		await pl.stop();
		expect(stored("before the restart", "after the restart")).toEqual(["before the restart", "after the restart"]);
	});

	it("Given a run whose agent has not answered a Stop, When PrismaLens stops, Then the run's late end reopens nothing, and the next start shows it cancelled", async () => {
		const id = await pl.startChat("wait here fake-session:ignores-stop", "auto");
		await eventually(
			() => pl.api<{ events: CanonicalEvent[] }>(`${threadPath(id)}/events?limit=200`),
			(page) => page.events.some((e) => e.kind === "tool_result" && e.result.toolCallId === "toolu_deaf"),
			"the run to reach its held step",
			20_000,
		);
		const { rootRequestId } = await pl.api<{ rootRequestId?: string }>(threadPath(id));
		const pressed = await pl.fetchAs("POST", `${threadPath(id)}/cancel`, { rootRequestId });
		expect(pressed.status).toBe(200);
		const before = await readThreadRow(pl, id);
		expect({ status: before.status, asked: before.stopRequestedAt !== null }).toEqual({ status: "running", asked: true });
		// A stop soon after a start counts towards a boot loop, which would hold the next start's runs.
		await countAsLongRunning(pl);
		/** The run's own end, which it can no longer store. */
		const lateEnds = async () => errors.filter((m) => m === `Failed to persist cancelled status: ${STOPPING}`).length;

		const { ended } = await beginStop();
		await ended;
		expect(await lateEnds()).toBe(0);
		await eventually(lateEnds, (n) => n === 1, "the run to end after the stop", 30_000);
		await settle();
		expect(afterClose()).toEqual([]);

		await pl.boot();
		await eventually(() => readThreadRow(pl, id), (t) => t.status === "cancelled", "the thread to be cancelled");
		expect((await readJob(pl, id)).status).toBe("cancelled");
	});
});
