// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How a thread stops others: its own at once, anyone else's after one approval that holds only for
 * the turns the card named. Real SQLite, approvals and gateway; no agent runs, so a "running" thread
 * is one whose run is gone unless a test says its run hears the stop.
 */
import { randomUUID } from "node:crypto";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { executeTool, isFailure } from "@prismalens/integrations/harness";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DispatchService } from "../../src/infrastructure/dispatch/dispatch.service.js";
import type { PendingActionsService } from "../../src/modules/thread-tree/pending-actions.service.js";
import type { ThreadCaller } from "../../src/modules/thread-tools/caller.js";
import type { ThreadTools } from "../../src/modules/thread-tools/thread-tools.service.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { short, threadKit } from "./support/thread-kit.js";

vi.setConfig({ testTimeout: 20_000 }); // a stop waits up to 5 s for a slow turn; 3x the slowest (#1154)

const pl = new ScenarioApp();
const { project, thread, set, call } = threadKit(pl);

let shared: string;
let dispatch: DispatchService;
let actions: PendingActionsService;
let tools: ThreadTools;

beforeAll(async () => {
	await pl.boot({ pauseDispatch: true });
	shared = await project("shared");
	const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
	const { PendingActionsService } = await import("../../src/modules/thread-tree/pending-actions.service.js");
	const { ThreadTools } = await import("../../src/modules/thread-tools/thread-tools.service.js");
	dispatch = pl.resolve<DispatchService>(DispatchService) as DispatchService;
	actions = pl.resolve<PendingActionsService>(PendingActionsService) as PendingActionsService;
	tools = pl.resolve<ThreadTools>(ThreadTools) as ThreadTools;
}, 120_000);

afterEach(() => {
	vi.restoreAllMocks();
});

afterAll(async () => {
	await pl.dispose();
}, 120_000);

/** A thread whose turn runs, with the job that names the turn. */
async function running(title: string, data: Record<string, unknown> = {}): Promise<string> {
	const id = await thread(title, { repositoryId: shared, status: "running", ...data });
	await turn(id, `turn-${id}`);
	return id;
}
async function turn(id: string, turnId: string): Promise<void> {
	const payload = JSON.stringify({ threadId: id, turn: { id: turnId } });
	await (await pl.prisma()).job.upsert({
		where: { threadId: id },
		create: { threadId: id, payload, status: "running", claimedAt: new Date() },
		update: { payload },
	});
}
const caller = (accessLevel = "supervised") => running("Caller", { accessLevel });
const statusOf = async (id: string) =>
	(await (await pl.prisma()).thread.findUniqueOrThrow({ where: { id } })).status;
const stop = (from: string, args: Record<string, unknown>) =>
	call(from, "pl_thread_stop", { requestId: `stop-${randomUUID()}`, ...args });
const lineOf = (text: string, id: string) =>
	text.split("\n").find((l) => l.includes(short(id)));
const cards = async (callerId: string) =>
	(await pl.prisma()).pendingAction.findMany({ where: { callerId }, orderBy: { createdAt: "asc" } });

async function answer(callerId: string, askId: string | null, decision: "approve" | "deny") {
	await pl.api(`${threadPath(callerId)}/asks/${askId}`, {
		method: "POST",
		body: { askId, answer: { kind: "permission", decision } },
	});
}
/** What the approved stop did, as the caller is told. */
async function approve(callerId: string): Promise<string> {
	const [row] = await cards(callerId);
	await answer(callerId, row?.askId ?? null, "approve");
	const done = await eventually(
		async () => (await cards(callerId))[0],
		(r) => r?.state === "done" || r?.state === "failed",
		"the approved stop to run",
		15_000,
	);
	return JSON.parse(done?.result as string);
}

describe("A thread stops the ones it started", () => {
	it("Given one it started, Then it stops at once with no card, and the answer names it with its link", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const out = await stop(me, { threads: [short(child)] });
		expect(out.text.split("\n").slice(0, 3)).toEqual([
			"1 stopped.",
			`- stopped · ${short(child)} "Child" /threads/${child}`,
			"To give a stopped thread new work, message it with pl_thread_send.",
		]);
		expect(await statusOf(child)).toBe("cancelled");
		expect(await cards(me)).toEqual([]);
	});

	it("Given one whose run hears the stop, Then it is stopped when its turn ends in time and `stopping` when it doesn't", async () => {
		const me = await caller();
		const [quick, slow] = [await running("Quick", { parentId: me }), await running("Slow", { parentId: me })];
		vi.spyOn(dispatch, "requestCancel").mockImplementation(async (id) => {
			if (id === quick) setTimeout(() => void set(quick, { status: "cancelled" }), 300);
			return 1;
		});
		const out = await stop(me, { threads: [quick, slow] });
		expect(out.text.split("\n")[0]).toBe("1 stopped, 1 stopping.");
		expect(lineOf(out.text, quick)).toMatch(/^- stopped · /);
		expect(lineOf(out.text, slow)).toMatch(/^- stopping · /);
	});

	it("Given its own next to one that ended, one it can't read, and itself, Then each gets its own outcome", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const ended = await thread("Ended", { repositoryId: shared, parentId: me });
		const theirs = await thread("Theirs", { repositoryId: await project("theirs"), status: "running" });
		const out = await stop(me, { threads: [child, ended, theirs, me] });
		expect(out.text.split("\n")[0]).toBe("1 stopped, 1 skipped, 2 refused.");
		expect(lineOf(out.text, ended)).toBe(`- skipped · ${short(ended)} "Ended" /threads/${ended} · not running`);
		expect(out.text).toContain(`- refused · No thread "${theirs}" that you can read.`);
		expect(out.text).toContain("- refused · That is this thread itself.");
		expect(out.text).not.toContain("Theirs");
		expect(await statusOf(theirs)).toBe("running");
	});

	it("Given a stopped thread that started another, Then the one still running is named, not stopped", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const grandchild = await running("Grandchild", { parentId: child });
		const out = await stop(me, { threads: [child] });
		expect(out.text).toContain(
			`Threads they started that still run:\n- ${short(grandchild)} "Grandchild" /threads/${grandchild}`,
		);
		expect(await statusOf(grandchild)).toBe("running");
	});

	it("Given the same requestId twice, Then the second gets the first answer and stops nothing more; with other threads it is refused", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const requestId = "stop-once-1";
		const first = await stop(me, { threads: [child], requestId });
		await set(child, { status: "running" });
		await turn(child, "a-later-turn");
		const again = await stop(me, { threads: [child], requestId });
		expect(again.text).toBe(first.text);
		expect(await statusOf(child)).toBe("running");
		const other = await stop(me, { threads: [child, "starter"], requestId });
		expect(other.value).toMatchObject({ error: "request_id_conflict" });
	});

	it.each([
		["nothing", {}],
		["both threads and a set", { threads: ["starter"], set: "s1" }],
	])("Given %s to stop, Then it is refused with what to pass", async (_name, args) => {
		const out = await stop(await caller(), args);
		expect(out.value).toMatchObject({
			error: "invalid_input",
			message: "Name the threads in `threads`, or pass a `set`: one of the two.",
		});
	});
});

describe("A thread stops a set it listed", () => {
	const listSet = async (from: string, args: Record<string, unknown>) =>
		(await call(from, "pl_thread_list", args)).text.match(/set `([^`]+)`/)?.[1] as string;

	it("Given a set with others' threads in it, Then only its own are stopped and no card opens", async () => {
		const own = await project("set");
		const me = await caller();
		await set(me, { repositoryId: own });
		const [mine, foreign] = [
			await running("Mine", { repositoryId: own, parentId: me }),
			await running("Foreign", { repositoryId: own }),
		];
		const out = await stop(me, { set: await listSet(me, {}) });
		expect(out.text.split("\n")[0]).toBe("1 stopped, 1 skipped.");
		expect(out.text).toContain("- skipped · 1 of the set · not started by you; name them in `threads`");
		expect([await statusOf(mine), await statusOf(foreign)]).toEqual(["cancelled", "running"]);
		expect(await cards(me)).toEqual([]);
	});

	it("Given a set of working threads one of which now waits for the user, Then that one is left alone", async () => {
		const me = await caller();
		const [busy, asking] = [await running("Busy", { parentId: me }), await running("Asking", { parentId: me })];
		const listed = await listSet(me, { startedBy: "me", status: ["working"] });
		await set(asking, { awaitingApprovalAt: new Date() });
		const out = await stop(me, { set: listed });
		expect(out.text.split("\n")[0]).toBe("1 stopped, 1 skipped.");
		expect(lineOf(out.text, asking)).toMatch(/ · now approval$/);
		expect([await statusOf(busy), await statusOf(asking)]).toEqual(["cancelled", "running"]);
	});

	it("Given another thread's set, Then it is not found and nothing stops", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const listed = await listSet(me, { startedBy: "me" });
		const out = await stop(await caller(), { set: listed });
		expect(out.value).toMatchObject({ error: "not_found", message: "That set is no longer kept." });
		expect(await statusOf(child)).toBe("running");
	});
});

describe("A thread stops one it did not start", () => {
	it("Given two others and one of its own, Then one card names the others with links and the reason, and approval stops all three", async () => {
		const me = await caller();
		const [a, b, mine] = [await running("Alpha"), await running("Beta"), await running("Mine", { parentId: me })];
		const out = await stop(me, { threads: [a, b, mine], reason: "They repeat this work." });
		expect(out.value).toMatchObject({ status: "pending_approval" });
		expect(await Promise.all([a, b, mine].map(statusOf))).toEqual(["running", "running", "running"]);
		const [row, ...more] = await cards(me);
		expect(more).toEqual([]);
		const asked = (await (await pl.prisma()).toolAsk.findUniqueOrThrow({ where: { askId: row?.askId as string } })).ask;
		expect(JSON.parse(asked)).toMatchObject({
			title: "Stop 3 threads",
			detail: `They repeat this work.\n"Alpha" /threads/${a}\n"Beta" /threads/${b}\nAnd 1 this thread started.`,
		});
		expect((await approve(me)).split("\n")[0]).toBe("3 stopped.");
		expect(await Promise.all([a, b, mine].map(statusOf))).toEqual(["cancelled", "cancelled", "cancelled"]);
	});

	it("Given a newer turn began before the approval, Then that thread is skipped and keeps running", async () => {
		const me = await caller();
		const other = await running("Other");
		await stop(me, { threads: [other] });
		await turn(other, "a-newer-turn");
		const told = await approve(me);
		expect(told).toBe(`1 skipped.\n- skipped · ${short(other)} "Other" /threads/${other} · that turn has ended and a newer one runs`);
		expect(await statusOf(other)).toBe("running");
	});

	it("Given the user denies it, Then nothing stops and a repeat is told so", async () => {
		const me = await caller();
		const other = await running("Other");
		const args = { threads: [other], requestId: "stop-denied-1" };
		await stop(me, args);
		await answer(me, (await cards(me))[0]?.askId ?? null, "deny");
		await eventually(async () => (await cards(me))[0]?.state, (s) => s === "denied", "the denial", 10_000);
		expect((await stop(me, args)).value).toMatchObject({ error: "disabled", message: "The user denied pl_thread_stop." });
		expect(await statusOf(other)).toBe("running");
	});

	it("Given the same stop asked again with a new key while its card waits, Then no second card opens", async () => {
		const me = await caller();
		const other = await running("Other");
		const [first, again] = [await stop(me, { threads: [other] }), await stop(me, { threads: [other] })];
		expect(again.value.actionId).toBe(first.value.actionId);
		expect(await cards(me)).toHaveLength(1);
	});

	it("Given a crash after the first of two stops, Then the rerun stops the one left and tells of both", async () => {
		const me = await caller();
		const [a, b] = [await running("Alpha"), await running("Beta")];
		await stop(me, { threads: [a, b] });
		const [row] = await cards(me);
		await set(a, { status: "cancelled" });
		await (await pl.prisma()).pendingAction.update({ where: { id: row?.id }, data: { state: "executing" } });
		const out = await actions.execute(row?.id as string);
		expect(isFailure(out)).toBe(false);
		const text = isFailure(out) ? "" : String(out.value);
		expect(text.split("\n")[0]).toBe("1 stopped, 1 skipped.");
		expect(lineOf(text, a)).toMatch(/ · not running$/);
		expect(await statusOf(b)).toBe("cancelled");
	});

	it("Given Full access, Then it stops at once with no card", async () => {
		const me = await caller("full-access");
		const other = await running("Other");
		expect((await stop(me, { threads: [other] })).text.split("\n")[0]).toBe("1 stopped.");
		expect(await statusOf(other)).toBe("cancelled");
		expect(await cards(me)).toEqual([]);
	});
});

describe("A stop asked again", () => {
	it("Given it failed after the turn was stopped, Then the retry leaves a newer turn running", async () => {
		const me = await caller();
		const child = await running("Child", { parentId: me });
		const args = { threads: [child], requestId: "stop-failed-half-way" };
		vi.spyOn(actions, "cancelFor").mockRejectedValueOnce(new Error("disk full"));
		expect((await stop(me, args)).value).toMatchObject({ error: "internal" });
		await set(child, { status: "running" });
		await turn(child, "turn-next");
		const again = await stop(me, args);
		expect(lineOf(again.text, child)).toBe(
			`- skipped · ${short(child)} "Child" /threads/${child} · that turn has ended and a newer one runs`,
		);
		expect(await statusOf(child)).toBe("running");
	});

	it("Given its requestId is then used to start a thread, Then that is a conflict, not the stop's answer", async () => {
		const me = await caller();
		const other = await running("Other");
		await stop(me, { threads: [other], requestId: "shared-key" });
		const start = await call(me, "pl_thread_start", { brief: "Fix the retry loop in the checkout.", title: "Fix it", requestId: "shared-key" });
		expect(start.value).toMatchObject({ error: "request_id_conflict" });
	});
});

describe("A connected app stops threads", () => {
	/** An app that may see one project, whose limits a test sets. */
	function app(over: Partial<ThreadCaller> = {}): ThreadCaller {
		return {
			audience: "outside",
			id: "app:one",
			visible: async () => ({ repositoryId: shared }),
			mine: async () => ({ triggerReason: "app:one" }),
			projects: async () => ({ id: shared }),
			check: async () => null,
			level: async () => "supervised",
			room: async () => ({ running: 0, limit: 4 }),
			link: (path) => `http://localhost:3000${path}`,
			stopper: async () => ({ by: "app", id: "one", name: "One" }),
			noteRead: async () => {},
			once: (_call, act) => act(async () => {}, null),
			...over,
		};
	}
	async function outside(as: ThreadCaller, args: Record<string, unknown>) {
		const tool = tools.outside(as).find((t) => t.name === "pl_thread_stop");
		return (
			await executeTool(tool as never, { requestId: "outside-stop", ...args }, { runId: "", signal: new AbortController().signal })
		).output;
	}

	it("Given one it started and one it didn't, Then below Full access only its own is stopped and the other names where the user can", async () => {
		const [own, other] = [await running("Own", { triggerReason: "app:one" }), await running("Other")];
		const text = await outside(app(), { threads: [own, other] });
		expect(lineOf(text, own)).toMatch(/^- stopped · /);
		expect(lineOf(text, other)).toBe(
			`- refused · ${short(other)} "Other" http://localhost:3000/threads/${other} · you did not start it, so only the user can stop it, at its link`,
		);
		expect([await statusOf(own), await statusOf(other)]).toEqual(["cancelled", "running"]);
	});

	it("Given Full access, Then it may stop one it didn't start", async () => {
		const other = await running("Other");
		expect(await outside(app({ level: async () => "full-access" }), { threads: [other] })).toContain("1 stopped.");
		expect(await statusOf(other)).toBe("cancelled");
	});

	it("Given an app that may only view, Then nothing stops and the refusal itself is the answer; the check names the action, project, level and thread", async () => {
		const own = await running("Own", { triggerReason: "app:one", accessLevel: "auto" });
		const seen: unknown[] = [];
		const text = await outside(
			app({
				check: async (...args) => {
					seen.push(args);
					return { failure: { error: "disabled", message: "This app may only view.", next: "x" } } as never;
				},
			}),
			{ threads: [own] },
		);
		expect(JSON.parse(text.slice(text.indexOf("{")))).toEqual({ error: "disabled", message: "This app may only view.", next: "x" });
		expect(seen).toEqual([["stop", { projectId: shared, level: "auto" }, own]]);
		expect(await statusOf(own)).toBe("running");
	});

	it("Given a crash after a stop bound its turns, Then the rerun stops only those turns", async () => {
		const [same, newer] = [await running("Same", { triggerReason: "app:one" }), await running("Newer", { triggerReason: "app:one" })];
		let bound = "";
		const rerun = app({
			once: async (_call, act) => {
				await act(async (b) => {
					bound = b;
					throw new Error("the process died");
				}, null).catch(() => {});
				await turn(newer, "a-newer-turn");
				return act(async () => {}, bound);
			},
		});
		const text = await outside(rerun, { threads: [same, newer] });
		expect(JSON.parse(bound)).toEqual({ [same]: `turn-${same}`, [newer]: `turn-${newer}` });
		expect(lineOf(text, same)).toMatch(/^- stopped · /);
		expect(lineOf(text, newer)).toMatch(/ · that turn has ended and a newer one runs$/);
		expect(await statusOf(newer)).toBe("running");
	});

	it("Given a stop, Then `once` is told the tool, its key, the action and the thread's whole id", async () => {
		const own = await running("Own", { triggerReason: "app:one" });
		const seen: unknown[] = [];
		await outside(app({ once: async (c) => { seen.push(c); return { value: "" }; } }), { threads: [short(own)] });
		expect(seen).toEqual([
			{ tool: "pl_thread_stop", requestId: "outside-stop", args: { threads: [short(own)], requestId: "outside-stop" }, action: "stop", threadId: own },
		]);
	});
});
