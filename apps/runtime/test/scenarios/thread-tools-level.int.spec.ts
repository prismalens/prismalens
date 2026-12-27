// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Starting and stopping another thread follow the calling thread's permission level, as any tool
 * call does. Real SQLite, approvals and gateway; no agent runs.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { threadPath } from "@prismalens/wire/thread-paths";
import { threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 20_000 }); // a booted app with real SQLite, on a loaded machine (#1154)

const pl = new ScenarioApp();
const { project, thread, call } = threadKit(pl);
const BELOW_FULL = ["supervised", "auto-edits", "auto"];

let shared: string;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
}, 120_000);

afterAll(async () => {
	await pl.dispose();
}, 120_000);

const caller = (accessLevel: string) => thread("Caller", { repositoryId: shared, status: "running", accessLevel });
const statusOf = async (id: string) => (await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).status;
const startedBy = async (id: string) => (await pl.prisma()).thread.count({ where: { parentId: id } });
const asksOf = async (threadId: string) => (await pl.prisma()).toolAsk.count({ where: { threadId } });

const start = (from: string) =>
	call(from, "pl_thread_start", {
		title: "Fix the retry loop",
		brief: "Fix the retry loop in the checkout.",
		workspace: { kind: "same_project_fresh" },
		requestId: "level-start",
	});

/** A running thread the caller did not start, so stopping it is not the caller's own to do. */
const other = () => thread("Other", { repositoryId: shared, status: "running" });
const stop = (from: string, id: string) => call(from, "pl_thread_stop", { threads: [id], requestId: "level-stop" });

describe("Starting a thread follows the thread's level", () => {
	it("Given Full access, Then the thread is started with no ask", async () => {
		const me = await caller("full-access");
		expect((await start(me)).value).toMatchObject({ status: "started", access: "full-access" });
		expect(await startedBy(me)).toBe(1);
		expect(await asksOf(me)).toBe(0);
	});

	it.each(BELOW_FULL)("Given %s, Then the user is asked and nothing starts", async (level) => {
		const me = await caller(level);
		expect((await start(me)).value).toMatchObject({ status: "pending_approval" });
		expect(await startedBy(me)).toBe(0);
		expect(await asksOf(me)).toBe(1);
	});
});

describe("Stopping another thread follows the thread's level", () => {
	it("Given Full access, Then it is stopped with no ask", async () => {
		const me = await caller("full-access");
		const id = await other();
		expect((await stop(me, id)).text.split("\n")[0]).toBe("1 stopped.");
		expect(await statusOf(id)).toBe("cancelled");
		expect(await asksOf(me)).toBe(0);
	});

	it.each(BELOW_FULL)("Given %s, Then the user is asked and it keeps running", async (level) => {
		const me = await caller(level);
		const id = await other();
		expect((await stop(me, id)).value).toMatchObject({ status: "pending_approval" });
		expect(await statusOf(id)).toBe("running");
		expect(await asksOf(me)).toBe(1);
	});
});

describe("Two identical calls made on purpose", () => {
	const approveAll = async (from: string) => {
		const rows = await (await pl.prisma()).pendingAction.findMany({ where: { callerId: from, state: "pending" } });
		for (const row of rows)
			await pl.api(`${threadPath(from)}/asks/${row.askId}`, {
				method: "POST",
				body: { askId: row.askId, answer: { kind: "permission", decision: "approve" } },
			});
		await eventually(
			async () => (await pl.prisma()).pendingAction.count({ where: { callerId: from, state: "done" } }),
			(n) => n === rows.length,
			"the approved calls to run",
			15_000,
		);
	};
	const same = { title: "Fix the retry loop", brief: "Fix the retry loop in the checkout.", workspace: { kind: "same_project_fresh" } };

	it.each(BELOW_FULL)("Given %s, Then two starts open two cards and start two threads, and a retry opens none", async (level) => {
		const me = await caller(level);
		await call(me, "pl_thread_start", { ...same, requestId: "one" });
		await call(me, "pl_thread_start", { ...same, requestId: "two" });
		await call(me, "pl_thread_start", { ...same, requestId: "two" });
		expect(await asksOf(me)).toBe(2);

		await approveAll(me);

		expect(await startedBy(me)).toBe(2);
	});

	it("Given two identical messages, Then each has its own card and both are sent", async () => {
		const me = await caller("supervised");
		const to = await other();
		for (const requestId of ["one", "two"]) await call(me, "pl_thread_send", { to, text: "Again.", requestId });
		expect(await asksOf(me)).toBe(2);

		await approveAll(me);

		expect(await (await pl.prisma()).threadMessage.count({ where: { fromId: me, toId: to } })).toBe(2);
	});
});

describe("A started thread reports back to its starter", () => {
	const started = async (level: string) => {
		const starter = await other();
		const me = await thread("Started", { repositoryId: shared, status: "running", accessLevel: level, parentId: starter });
		return { starter, me };
	};
	const send = (from: string, to: string, requestId: string) =>
		call(from, "pl_thread_send", { to, text: "The pool is exhausted.", requestId });

	it.each(BELOW_FULL)("Given %s, Then `starter`, its link and its id are each sent with no ask, and another thread asks", async (level) => {
		const { starter, me } = await started(level);
		for (const [to, requestId] of [["starter", "by-name"], [`/threads/${starter}`, "by-link"], [starter, "by-id"]] as const)
			expect((await send(me, to, requestId)).value).toMatchObject({ status: "queued", link: `/threads/${starter}` });
		expect(await asksOf(me)).toBe(0);

		expect((await send(me, await other(), "elsewhere")).value).toMatchObject({ status: "pending_approval" });
		expect(await asksOf(me)).toBe(1);
	});
});
