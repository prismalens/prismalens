// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type {
	LiveChange,
	SettleGroupResponse,
	ThreadGroupList,
	ThreadOrderResponse,
	UndoResponse,
	UnsettleGroupResponse,
} from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../transport/live/live-changes.js";
import { eventually, ScenarioApp } from "../../test/scenarios/support/scenario-app.js";

vi.setConfig({ testTimeout: 30_000 });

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

async function group(name: string): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position: 0 } })).id;
}

async function seed(groupId: string, rows: Array<[title: string, minute: number, place?: number, over?: Record<string, unknown>]>): Promise<Ids> {
	const prisma = await pl.prisma();
	const ids: Ids = {};
	for (const [title, minute, place, over] of rows) {
		const made = await prisma.thread.create({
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
				listPosition: place ?? null,
				...over,
			},
		});
		ids[title] = made.id;
	}
	return ids;
}

/** A second open window: it hears every change the app sends from now on. */
function watchWindow() {
	const frames: LiveChange[] = [];
	const abort = new AbortController();
	void (async () => {
		for await (const change of liveChanges.subscribe(abort.signal)) if (!("reset" in change)) frames.push(change);
	})();
	return { frames, stop: () => abort.abort() };
}

/** Waits until every change noted so far has been sent: the slowest window, the thread list's, closes last. */
async function flushed(w: ReturnType<typeof watchWindow>): Promise<string> {
	const sentinel = randomUUID();
	liveChanges.noteTopic("threads", sentinel);
	await eventually(async () => w.frames, (f) => f.some((c) => c.topics.includes("threads") && (!c.scope || c.scope.includes(sentinel))), "the thread list's change window to close", 15_000);
	return sentinel;
}

/** Lets the writes a test's setup noted reach no window it is about to watch. */
async function settleSetup(): Promise<void> {
	const w = watchWindow();
	await flushed(w);
	w.stop();
}

const changesOf = (w: ReturnType<typeof watchWindow>) => w.frames.filter((c) => c.topics.includes("threadRuns"));

/** Runs the next transaction's callback and then fails it, as a database error before commit does. */
async function rollNextTransactionBack() {
	const prisma = await pl.prisma();
	const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
	let armed = true;
	const target: { $transaction: unknown } = prisma;
	return vi.spyOn(target, "$transaction", "get").mockReturnValue(((...args: unknown[]) => {
		const [run, ...rest] = args;
		if (!armed || typeof run !== "function") return real(...args);
		armed = false;
		return real(async (tx: unknown) => {
			await (run as (t: unknown) => Promise<unknown>)(tx);
			throw new Error("the commit failed");
		}, ...rest);
	}) as never);
}

describe("What a second open window hears", () => {
	it("A move sends the other window one change for the threads list after it commits", async () => {
		const g = await group("move heard");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);
		await settleSetup();
		const w = watchWindow();

		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [t.C], groupId: g, beforeId: t.A } });
		await flushed(w);
		w.stop();

		expect(changesOf(w)).toHaveLength(1);
	});

	it("A group settle of many threads sends one change, an Undo of it sends one, and an Undo of a move sends one", async () => {
		const g = await group("settle and undo heard");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);
		await settleSetup();

		const settleWindow = watchWindow();
		const settled = await pl.api<SettleGroupResponse>(`/thread-groups/${g}/settle`, { method: "POST" });
		await flushed(settleWindow);
		settleWindow.stop();
		expect(settled.ids.slice().sort()).toEqual(Object.values(t).sort());
		expect(changesOf(settleWindow)).toHaveLength(1);

		await settleSetup();
		const undoWindow = watchWindow();
		const undone = await pl.api<UnsettleGroupResponse>("/thread-groups/unsettle", { method: "POST", body: { settled: settled.settled as string } });
		await flushed(undoWindow);
		undoWindow.stop();
		expect(undone.ids.slice().sort()).toEqual(Object.values(t).sort());
		expect(changesOf(undoWindow)).toHaveLength(1);

		const move = await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [t.D], groupId: g, beforeId: t.A } });
		await settleSetup();
		const moveUndoWindow = watchWindow();
		const reverted = await pl.api<UndoResponse>("/thread-groups/undo", { method: "POST", body: { undo: move.undo as string } });
		await flushed(moveUndoWindow);
		moveUndoWindow.stop();
		expect(reverted).toEqual({ outcome: "undone", skipped: [] });
		expect(changesOf(moveUndoWindow)).toHaveLength(1);
	});

	it("A move whose transaction rolls back sends the other window nothing", async () => {
		const g = await group("move rolled back");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);
		await settleSetup();
		const w = watchWindow();

		const hook = await rollNextTransactionBack();
		let status: number;
		try {
			status = (await pl.fetchAs("POST", "/thread-groups/assign", { threadIds: [t.C], groupId: g, beforeId: t.A })).status;
		} finally {
			hook.mockRestore();
		}
		const sentinel = await flushed(w);
		expect(status).toBe(500);
		expect(w.frames.map((c) => ({ topics: c.topics, scope: c.scope }))).toEqual([{ topics: ["threads"], scope: [sentinel] }]);

		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [t.C], groupId: g, beforeId: t.A } });
		await flushed(w);
		w.stop();
		expect(changesOf(w)).toHaveLength(1);
	});

	it("A group settle whose transaction rolls back sends the other window nothing", async () => {
		const g = await group("settle rolled back");
		const t = await seed(g, [["A", 40], ["B", 30]]);
		await settleSetup();
		const w = watchWindow();

		const hook = await rollNextTransactionBack();
		let status: number;
		try {
			status = (await pl.fetchAs("POST", `/thread-groups/${g}/settle`, {})).status;
		} finally {
			hook.mockRestore();
		}
		const sentinel = await flushed(w);
		expect(status).toBe(500);
		expect(w.frames.map((c) => ({ topics: c.topics, scope: c.scope }))).toEqual([{ topics: ["threads"], scope: [sentinel] }]);

		const again = await pl.api<SettleGroupResponse>(`/thread-groups/${g}/settle`, { method: "POST" });
		await flushed(w);
		w.stop();
		expect(again.ids.slice().sort()).toEqual(Object.values(t).sort());
		expect(changesOf(w)).toHaveLength(1);
	});

	it("A visit in one window sends the other a visits change, and the group's failed count there drops from 1 to 0", async () => {
		const g = await group("visit heard");
		const t = await seed(g, [["Failing", 40, undefined, { status: "failed", lastTurnOutcome: "error", lastVisitedAt: null }]]);
		const counts = async () => {
			const found = (await pl.api<ThreadGroupList>("/thread-groups")).groups.find((x) => x.id === g);
			return found && { threads: found.threads, failed: found.failed };
		};
		expect(await counts()).toEqual({ threads: 1, failed: 1 });
		await settleSetup();
		const w = watchWindow();

		await pl.api<{ lastVisitedAt: string }>(`/threads/${t.Failing}/visit`, { method: "POST" });
		await flushed(w);
		w.stop();

		expect(w.frames.flatMap((c) => c.topics)).toContain("visits");
		expect(await counts()).toEqual({ threads: 1, failed: 0 });
	});
});
