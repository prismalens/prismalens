// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type {
	SettleGroupResponse,
	SettleResponse,
	ThreadFeed,
	ThreadOrderResponse,
	UnsettleGroupResponse,
} from "@prismalens/wire";
import { SETTLE_UNDO_MS } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../test/scenarios/support/scenario-app.js";
import { onThreadTerminal } from "../agents/harness/thread-scripts.js";
import { ThreadGroupsService } from "./thread-groups.service.js";
import { ThreadLifecycleService } from "./thread-lifecycle.service.js";

vi.setConfig({ testTimeout: 13_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	await pl.dispose();
});

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000);
const SEEN = new Date("2099-01-01T00:00:00.000Z");
const STAMP = new Date("2025-06-01T00:00:00.000Z");

type Ids = Record<string, string>;
type Facts = { askKind?: "permission" | "question"; over?: Record<string, unknown>; wake?: Record<string, unknown> };

async function group(name: string, parentGroupId: string | null = null): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position: 0, parentGroupId } })).id;
}

/** One quiet, seen thread in the status `facts` give it, created `minute` minutes after a fixed time. */
async function threadIn(groupId: string | null, title: string, minute: number, facts: Facts = {}): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.thread.create({
		data: {
			status: "completed",
			title,
			lastTurnOutcome: "answered",
			autoSettle: "never",
			createdAt: at(minute),
			lastActivityAt: at(minute),
			lastVisitedAt: SEEN,
			updatedAt: STAMP,
			groupId,
			...facts.over,
		},
	});
	const id = row.id;
	if (facts.askKind) {
		const askId = randomUUID();
		const ask = {
			askId,
			threadId: id,
			kind: facts.askKind,
			title: `Ask of ${title}`,
			openedAt: at(minute).toISOString(),
			source: { kind: "tool", tool: "test-tool", requestId: askId },
			requiresHost: false,
			...(facts.askKind === "permission"
				? { permission: { toolKind: "execute", options: [{ optionId: "o1", name: "Allow once", kind: "allow_once" }] } }
				: {
						questions: [
							{
								id: "q1",
								prompt: "Which one?",
								multiSelect: false,
								allowOther: false,
								options: [
									{ id: "a", label: "A" },
									{ id: "b", label: "B" },
								],
							},
						],
					}),
		};
		await prisma.toolAsk.create({ data: { askId, threadId: id, ask: JSON.stringify(ask), status: "open", openedAt: at(minute) } });
	}
	if (facts.wake)
		await prisma.threadWake.create({
			data: { threadId: id, kind: "limit", at: at(minute), reason: "wake", state: "pending", payload: "{}", ...facts.wake },
		});
	return id;
}

async function feedOf(groupId: string) {
	const res = await pl.api<ThreadFeed>(`/threads/feed?groupId=${groupId}&limit=100`);
	return res.units.flatMap((u) => u.threads);
}

async function row(id: string) {
	const prisma = await pl.prisma();
	return prisma.thread.findUniqueOrThrow({ where: { id } });
}

async function rowsOf(ids: string[]) {
	const prisma = await pl.prisma();
	return prisma.thread.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } });
}

const settleGroup = (id: string) => pl.api<SettleGroupResponse>(`/thread-groups/${id}/settle`, { method: "POST" });
const unsettleGroup = (settled: string) => pl.api<UnsettleGroupResponse>("/thread-groups/unsettle", { method: "POST", body: { settled } });
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

type Write = (run: (w: unknown) => Promise<unknown>) => Promise<unknown>;

/** Wraps the groups' next write alone: the app's own loops open transactions of theirs at any time. */
function onNextWrite(wrap: (write: Write) => Write) {
	const groups = pl.resolve<ThreadGroupsService>(ThreadGroupsService) as unknown as { write: Write };
	const real = groups.write.bind(groups) as Write;
	return vi.spyOn(groups, "write").mockImplementationOnce(wrap(real));
}

/** Runs `change` after the settle picked its threads and before its transaction opens. */
const beforeNextWrite = (change: () => Promise<unknown>) =>
	onNextWrite((write) => async (run) => {
		await change();
		return write(run);
	});

/** Runs the next write's callback and then fails it, as a database error before commit does. */
const failNextWrite = () =>
	onNextWrite((write) => (run) =>
		write(async (w) => {
			await run(w);
			throw new Error("the commit failed");
		}),
	);

describe("Settle finished", () => {
	it("Settles the done and stopped threads of a group and its nested group with one deadline, and leaves every other thread with its one reason and no change", async () => {
		const g = await group("Settling");
		const n = await group("Nested", g);
		const prisma = await pl.prisma();
		const t: Ids = {
			done: await threadIn(g, "done", 10),
			stopped: await threadIn(g, "stopped", 11, { over: { lastTurnOutcome: "stopped" } }),
			nestedDone: await threadIn(n, "nestedDone", 12),
			running: await threadIn(g, "running", 13, { over: { status: "running", lastTurnOutcome: null } }),
			approval: await threadIn(g, "approval", 14, { askKind: "permission" }),
			question: await threadIn(n, "question", 15, { askKind: "question" }),
			failedUnseen: await threadIn(g, "failedUnseen", 16, { over: { status: "failed", lastTurnOutcome: "error", lastVisitedAt: null } }),
			failedSeen: await threadIn(g, "failedSeen", 17, { over: { status: "failed", lastTurnOutcome: "error" } }),
			blocked: await threadIn(g, "blocked", 18, { wake: { payload: JSON.stringify({ blocked: true }) } }),
			waiting: await threadIn(g, "waiting", 19, { wake: { kind: "agent" } }),
			owes: await threadIn(g, "owes", 20),
			pinned: await threadIn(g, "pinned", 21, { over: { pinnedAt: at(30) } }),
			archived: await threadIn(g, "archived", 22, { over: { archivedAt: at(30) } }),
			already: await threadIn(g, "already", 23, { over: { settledAt: at(5000) } }),
			elsewhere: await threadIn(null, "elsewhere", 24),
		};
		const owingPr = await prisma.pullRequest.create({
			data: { threadId: t.owes, host: "github", url: "https://github.com/acme/repo/pull/9002", repo: "acme/repo", number: 9002, source: "branch", state: "open" },
		});
		await prisma.prSubscription.create({
			data: { threadId: t.owes, prId: owingPr.id, url: owingPr.url, createdBy: "auto", state: "active", spec: "{}", since: at(20) },
		});
		const shown = [...(await feedOf(g)), ...(await feedOf(n))];
		expect(Object.fromEntries(shown.map((r) => [r.title, r.state?.status]))).toEqual({
			done: "done",
			stopped: "stopped",
			nestedDone: "done",
			running: "working",
			approval: "approval",
			question: "question",
			failedUnseen: "failed",
			failedSeen: "failed",
			blocked: "blocked",
			waiting: "waiting",
			owes: "done",
			pinned: "done",
			already: "done",
		});
		const settledIds = [t.done, t.stopped, t.nestedDone].sort();
		const others = Object.values(t).filter((id) => !settledIds.includes(id));
		const before = await rowsOf(others);
		const started = Date.now();

		const res = await settleGroup(g);

		expect(res.ids.slice().sort()).toEqual(settledIds);
		expect(res.left.slice().sort(byId)).toEqual(
			[
				{ id: t.running, reason: "running" },
				{ id: t.approval, reason: "asking" },
				{ id: t.question, reason: "asking" },
				{ id: t.failedUnseen, reason: "failed" },
				{ id: t.failedSeen, reason: "failed" },
				{ id: t.blocked, reason: "failed" },
				{ id: t.waiting, reason: "waiting" },
				{ id: t.owes, reason: "owes_work" },
				{ id: t.pinned, reason: "pinned" },
			].sort(byId),
		);
		const settled = await rowsOf(settledIds);
		const settledAt = settled[0]!.settledAt!;
		expect(settledAt.getTime()).toBeGreaterThanOrEqual(started);
		expect(settled.map((r) => [r.settledAt?.getTime(), r.teardownAt?.getTime(), r.updatedAt.getTime()])).toEqual(
			Array(3).fill([settledAt.getTime(), settledAt.getTime() + SETTLE_UNDO_MS, STAMP.getTime()]),
		);
		expect(settled.map((r) => r.settledBy)).toEqual(Array(3).fill('{"by":"person"}'));
		expect(res.undoUntil).toBe(new Date(settledAt.getTime() + SETTLE_UNDO_MS).toISOString());
		expect(res.settled).toEqual(expect.any(String));
		expect(await rowsOf(others)).toEqual(before);
	});

	it("Answers no settle token and no deadline when nothing in the group is finished", async () => {
		const g = await group("Nothing finished");
		const running = await threadIn(g, "running", 10, { over: { status: "running", lastTurnOutcome: null } });

		expect(await settleGroup(g)).toEqual({ settled: null, ids: [], undoUntil: null, left: [{ id: running, reason: "running" }] });
	});

	it("Undo takes the settle back: the settled threads have no settle or deadline time again, updatedAt is as it was, and no thread is left", async () => {
		const g = await group("Undone");
		const t: Ids = { a: await threadIn(g, "a", 10), b: await threadIn(g, "b", 11) };

		const res = await settleGroup(g);
		const undone = await unsettleGroup(res.settled as string);

		expect(undone.ids.slice().sort()).toEqual(Object.values(t).sort());
		expect(undone.left).toEqual([]);
		expect((await rowsOf(Object.values(t))).map((r) => [r.settledAt, r.teardownAt, r.settledBy, r.updatedAt.getTime()])).toEqual(Array(2).fill([null, null, null, STAMP.getTime()]));
	});

	it("Undo after the deadline answers ended for every thread, whether its teardown is past or already cleared, and leaves them settled", async () => {
		const g = await group("Too late");
		const t: Ids = { past: await threadIn(g, "past", 10), cleared: await threadIn(g, "cleared", 11) };
		const prisma = await pl.prisma();

		const res = await settleGroup(g);
		await prisma.thread.update({ where: { id: t.past }, data: { teardownAt: new Date(Date.now() - 1_000) } });
		await prisma.thread.update({ where: { id: t.cleared }, data: { teardownAt: null } });
		const settledAt = (await rowsOf(Object.values(t))).map((r) => r.settledAt?.getTime());
		const undone = await unsettleGroup(res.settled as string);

		expect(undone.ids).toEqual([]);
		expect(undone.left.slice().sort(byId)).toEqual([{ id: t.past, reason: "ended" }, { id: t.cleared, reason: "ended" }].sort(byId));
		expect((await rowsOf(Object.values(t))).map((r) => r.settledAt?.getTime())).toEqual(settledAt);
	});

	it("Undo still works after a thread moved to another group, and leaves a settle made since by a single Settle alone", async () => {
		const g = await group("Moves");
		const other = await group("Elsewhere");
		const t: Ids = { moved: await threadIn(g, "moved", 10), again: await threadIn(g, "again", 11) };

		const res = await settleGroup(g);
		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [t.moved], groupId: other } });
		await pl.fetchAs("POST", `/threads/${t.again}/settle`, { settled: false });
		const second = await pl.api<SettleResponse>(`/threads/${t.again}/settle`, { method: "POST", body: { settled: true } });
		const settledAgain = (await row(t.again)).settledAt?.getTime();
		const undone = await unsettleGroup(res.settled as string);

		expect(undone.ids).toEqual([t.moved]);
		expect(undone.left).toEqual([{ id: t.again, reason: "changed" }]);
		expect((await row(t.moved)).settledAt).toBeNull();
		expect([(await row(t.again)).settledAt?.getTime(), second.ids]).toEqual([settledAgain, [t.again]]);
	});

	it("Undo of a single Settle after a later group settle of the same thread is refused as changed and the group settle stands", async () => {
		const g = await group("Single then group");
		const id = await threadIn(g, "T", 10);

		const single = await pl.api<SettleResponse>(`/threads/${id}/settle`, { method: "POST", body: { settled: true } });
		expect(single.previous).toEqual([{ id, settledAt: null, settleActionId: expect.any(String) }]);
		await pl.api<SettleResponse>(`/threads/${id}/settle`, { method: "POST", body: { settled: false } });
		expect((await settleGroup(g)).ids).toEqual([id]);
		const settledAt = (await row(id)).settledAt?.getTime();

		const late = await pl.fetchAs("POST", `/threads/${id}/settle`, { settled: false, restore: single.previous });
		const body = (await late.json()) as { data?: { reason?: string } };
		expect([late.status, body.data?.reason]).toEqual([409, "changed"]);
		expect((await row(id)).settledAt?.getTime()).toBe(settledAt);
		expect((await pl.api<{ groups: Array<{ id: string; settled: number }> }>("/thread-groups")).groups.find((x) => x.id === g)?.settled).toBe(1);
	});

	it("A settle's deadline ends the wake a settled thread took on inside the window, leaves that of one reopened inside the window, and keeps both cron jobs", async () => {
		const g = await group("Teardown");
		const prisma = await pl.prisma();
		const t: Ids = { stays: await threadIn(g, "stays", 10), reopened: await threadIn(g, "reopened", 11) };
		expect((await settleGroup(g)).ids.slice().sort()).toEqual(Object.values(t).sort());
		for (const [title, id] of Object.entries(t))
			await prisma.cronJob.create({ data: { threadId: id, name: `job of ${title}`, schedule: "0 * * * *", prompt: "done", recurring: true, nextAt: new Date("2099-01-01T00:00:00.000Z") } });
		for (const id of Object.values(t))
			await prisma.threadWake.create({ data: { threadId: id, kind: "agent", at: new Date("2099-01-01T00:00:00.000Z"), reason: "later", payload: "{}" } });
		await pl.api<SettleResponse>(`/threads/${t.reopened}/settle`, { method: "POST", body: { settled: false } });
		await pl.resolve<ThreadLifecycleService>(ThreadLifecycleService)!.teardownDue(new Date(Date.now() + 60 * 60_000));

		const crons = await prisma.cronJob.findMany({ where: { threadId: { in: Object.values(t) } }, select: { threadId: true } });
		expect(crons.map((c) => c.threadId).sort()).toEqual(Object.values(t).sort());
		const state = async (id: string) => (await prisma.threadWake.findFirstOrThrow({ where: { threadId: id } })).state;
		expect([await state(t.stays), await state(t.reopened)]).toEqual(["cancelled", "pending"]);
	});
});

describe("A settle whose write fails or whose threads change under it", () => {
	it("A failed write settles nothing and leaves every row as it was, and the same settle works when sent again", async () => {
		const g = await group("Write fails");
		const t: Ids = { a: await threadIn(g, "a", 10), b: await threadIn(g, "b", 11) };
		const before = await rowsOf(Object.values(t));

		const fail = failNextWrite();
		let status: number;
		try {
			status = (await pl.fetchAs("POST", `/thread-groups/${g}/settle`, {})).status;
		} finally {
			fail.mockRestore();
		}
		expect(status).toBe(500);
		expect(await rowsOf(Object.values(t))).toEqual(before);
		expect((await settleGroup(g)).ids.slice().sort()).toEqual(Object.values(t).sort());
	});

	const races: Array<[string, "changed" | "pinned", (id: string, g: string) => Promise<unknown>]> = [
		["a run starts", "changed", async (id) => (await pl.prisma()).thread.update({ where: { id }, data: { status: "running" } })],
		["it is pinned", "pinned", async (id) => (await pl.prisma()).thread.update({ where: { id }, data: { pinnedAt: at(30) } })],
		["it leaves the group", "changed", async (id) => (await pl.prisma()).thread.update({ where: { id }, data: { groupId: null } })],
		[
			"a wake is set",
			"changed",
			async (id) => (await pl.prisma()).threadWake.create({ data: { threadId: id, kind: "agent", at: at(9000), reason: "later", payload: "{}", state: "pending" } }),
		],
		[
			"its pull request starts failing checks",
			"changed",
			async (id) =>
				(await pl.prisma()).pullRequest.create({
					data: {
						threadId: id,
						host: "github",
						url: `https://github.com/acme/repo/pull/${randomUUID().slice(0, 4)}`,
						repo: "acme/repo",
						number: 7000,
						source: "branch",
						state: "open",
						checks: JSON.stringify({ state: "failing", total: 3, failed: 1, pending: 0 }),
					},
				}),
		],
	];

	it.each(races)("When %s between the pick and the write, that thread is not settled and is left as %s, and the other finished thread is settled", async (_name, reason, change) => {
		const g = await group("Race");
		const changing = await threadIn(g, "changing", 10);
		const steady = await threadIn(g, "steady", 11);

		const hook = beforeNextWrite(() => change(changing, g));
		let res: SettleGroupResponse;
		try {
			res = await settleGroup(g);
		} finally {
			hook.mockRestore();
		}

		expect(res.ids).toEqual([steady]);
		expect(res.left).toEqual([{ id: changing, reason }]);
		expect((await row(changing)).settledAt).toBeNull();
		expect((await row(steady)).settledAt).not.toBeNull();
	});
});

describe("settling a group with scripts running", () => {
	it("stops its threads' scripts at once, leaving their plain shells and another thread's script running", async () => {
		const g = await group("scripts");
		const inside = [await threadIn(g, "one", 1), await threadIn(g, "two", 2)];
		const outside = await threadIn(null, "elsewhere", 3);
		const open = [...inside, outside].map((id) => {
			const script = vi.fn();
			const shell = vi.fn();
			onThreadTerminal(id, { script: true, stop: script });
			onThreadTerminal(id, { script: false, stop: shell });
			return { script, shell };
		});

		const res = await settleGroup(g);

		expect([...res.ids].sort()).toEqual([...inside].sort());
		expect(open.map((o) => [o.script.mock.calls.length, o.shell.mock.calls.length])).toEqual([[1, 0], [1, 0], [0, 0]]);
	});
});
