// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadFeed, ThreadOrderResponse, UndoResponse } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";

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

type Row = [title: string, minute: number, place?: number | null, over?: Record<string, unknown>];

async function group(name: string): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position: 0 } })).id;
}

/** Quiet, seen threads created `minute` minutes after a fixed time, which the feed reads as their activity; the newest shows first. */
async function seed(groupId: string | null, rows: Row[]): Promise<Record<string, string>> {
	const prisma = await pl.prisma();
	const ids: Record<string, string> = {};
	for (const [title, minute, place, over] of rows) {
		const row = await prisma.investigation.create({
			data: {
				kind: "chat",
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
		ids[title] = row.id;
	}
	return ids;
}

async function order(list: string): Promise<string[]> {
	const feed = await pl.api<ThreadFeed>(`/threads/feed?groupId=${list}&limit=100`);
	return feed.units.flatMap((u) => u.threads).map((t) => t.title ?? "");
}

async function snapshot(ids: string[]) {
	const prisma = await pl.prisma();
	return prisma.investigation.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } });
}

async function places(ids: Record<string, string>): Promise<Record<string, number | null>> {
	const prisma = await pl.prisma();
	const rows = await prisma.investigation.findMany({ where: { id: { in: Object.values(ids) } } });
	return Object.fromEntries(Object.entries(ids).map(([title, id]) => [title, rows.find((r) => r.id === id)?.listPosition ?? null]));
}

async function drag(ids: string[], groupId: string | null, side: { beforeId?: string; afterId?: string } = {}): Promise<string> {
	const res = await pl.api<ThreadOrderResponse>("/thread-groups/assign", {
		method: "POST",
		body: { threadIds: ids, groupId, ...side },
	});
	expect(res.undo).toEqual(expect.any(String));
	return res.undo as string;
}

const undo = (token: string) => pl.api<UndoResponse>("/thread-groups/undo", { method: "POST", body: { undo: token } });

async function refusal(path: string, body: unknown) {
	const res = await pl.fetchAs("POST", path, body);
	const json = (await res.json()) as { data?: { reason?: string } };
	return { status: res.status, reason: json.data?.reason };
}

describe("Undo of changes to the order of a group's threads", () => {
	it("Two drags in a group of four, undone one after another, leave exactly D A B C after the second Undo and A B C D after the first", async () => {
		const g = await group("two drags");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);

		const first = await drag([t.D], g, { beforeId: t.A });
		expect(await order(g)).toEqual(["D", "A", "B", "C"]);
		const second = await drag([t.B], g, { beforeId: t.D });
		expect(await order(g)).toEqual(["B", "D", "A", "C"]);

		expect(await undo(second)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["D", "A", "B", "C"]);
		expect(await undo(first)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);
		expect(await places(t)).toEqual({ A: null, B: null, C: null, D: null });
	});

	it("C dragged below D and then B dragged above A: Undo of C's drag gives B A C D", async () => {
		const g = await group("dragged down then up");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);

		const down = await drag([t.C], g, { afterId: t.D });
		expect(await order(g)).toEqual(["A", "B", "D", "C"]);
		await drag([t.B], g, { beforeId: t.A });
		expect(await order(g)).toEqual(["B", "A", "D", "C"]);

		expect(await undo(down)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["B", "A", "C", "D"]);
	});

	it("Sort by activity, a first drag, Undo of the drag and Undo of the sort bring the hand order A B C D back with its places 1 to 4", async () => {
		const g = await group("sort then drag");
		const t = await seed(g, [["A", 30, 1], ["B", 10, 2], ["C", 40, 3], ["D", 20, 4]]);
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);

		const sort = await pl.api<ThreadOrderResponse>("/thread-groups/unorder", { method: "POST", body: { list: g } });
		expect(sort.undo).toEqual(expect.any(String));
		expect(await order(g)).toEqual(["C", "A", "D", "B"]);

		const dragged = await drag([t.B], g, { beforeId: t.C });
		expect(await order(g)).toEqual(["B", "C", "A", "D"]);

		expect(await undo(dragged)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["C", "A", "D", "B"]);
		expect(await places(t)).toEqual({ A: null, B: null, C: null, D: null });

		expect(await undo(sort.undo as string)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3, D: 4 });
	});

	it("updatedAt of every thread stays as it was after a first drag, a one-row move, a sort and the Undo of each", async () => {
		const g = await group("updated at");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);
		const stamps = async () => (await snapshot(Object.values(t))).map((r) => r.updatedAt.toISOString());
		const untouched = Array(4).fill(STAMP.toISOString());

		const first = await drag([t.D], g, { beforeId: t.A });
		expect(await stamps()).toEqual(untouched);
		const move = await drag([t.A], g, { afterId: t.C });
		expect(await stamps()).toEqual(untouched);
		const sort = await pl.api<ThreadOrderResponse>("/thread-groups/unorder", { method: "POST", body: { list: g } });
		expect(await stamps()).toEqual(untouched);
		expect((await undo(sort.undo as string)).outcome).toBe("undone");
		expect(await stamps()).toEqual(untouched);
		expect((await undo(move)).outcome).toBe("undone");
		expect(await stamps()).toEqual(untouched);
		expect((await undo(first)).outcome).toBe("undone");
		expect(await stamps()).toEqual(untouched);
	});
});

describe("A drag while an agent works in the list", () => {
	let seq = 0;

	/** What a running agent does: events land and its last activity moves, one write after another. */
	async function agentWrites(id: string, count: number): Promise<Date> {
		const prisma = await pl.prisma();
		let last = at(0);
		for (let i = 0; i < count; i++) {
			seq += 1;
			last = at(1000 + seq);
			await prisma.investigationEvent.create({
				data: {
					investigationId: id,
					seq,
					branchId: "run",
					createdAt: last,
					event: JSON.stringify({ kind: "operator_message", text: `step ${seq}`, mode: "queue", delivered: true, resumed: [] }),
				},
			});
			await prisma.investigation.update({ where: { id }, data: { lastActivityAt: last } });
		}
		return last;
	}

	async function running(id: string) {
		const prisma = await pl.prisma();
		const row = await prisma.investigation.findUniqueOrThrow({ where: { id } });
		const events = await prisma.investigationEvent.count({ where: { investigationId: id } });
		return { status: row.status, place: row.listPosition, lastActivityAt: row.lastActivityAt, ordinal: row.eventOrdinal, events };
	}

	it("A first drag of a list holding a running thread succeeds while its agent writes, and the thread stays running with every event and its last activity as written", async () => {
		seq = 0;
		const g = await group("first drag, agent runs");
		const t = await seed(g, [["R", 50, null, { status: "running", lastTurnOutcome: null }], ["X", 40], ["Y", 30], ["Z", 20]]);
		expect(await order(g)).toEqual(["R", "X", "Y", "Z"]);

		const [res, last] = await Promise.all([drag([t.Z], g, { beforeId: t.X }), agentWrites(t.R, 5)]);
		expect(res).toEqual(expect.any(String));
		expect(await order(g)).toEqual(["R", "Z", "X", "Y"]);
		expect(await running(t.R)).toMatchObject({ status: "running", lastActivityAt: last, ordinal: 5, events: 5 });

		const after = await agentWrites(t.R, 3);
		expect(await running(t.R)).toMatchObject({ status: "running", lastActivityAt: after, ordinal: 8, events: 8 });
	});

	it("A drag directly below a running thread succeeds while its agent writes: the thread keeps place 1, the dragged one takes 1.5, and the agent's last activity is not overwritten", async () => {
		seq = 0;
		const g = await group("drag beside running");
		const t = await seed(g, [["R", 50, 1, { status: "running", lastTurnOutcome: null }], ["X", 40, 2], ["Y", 30, 3], ["Z", 20, 4]]);

		const [, last] = await Promise.all([drag([t.Z], g, { afterId: t.R }), agentWrites(t.R, 5)]);
		expect(await order(g)).toEqual(["R", "Z", "X", "Y"]);
		expect(await places(t)).toEqual({ R: 1, Z: 1.5, X: 2, Y: 3 });
		expect(await running(t.R)).toMatchObject({ status: "running", place: 1, lastActivityAt: last, ordinal: 5, events: 5 });
	});
});

describe("A drop on a screen that is out of date", () => {
	async function expectStale(ids: Record<string, string>, body: Record<string, unknown>, path = "/thread-groups/assign") {
		const before = await snapshot(Object.values(ids));
		expect(await refusal(path, body)).toEqual({ status: 409, reason: "stale" });
		expect(await snapshot(Object.values(ids))).toEqual(before);
	}

	it("Dropping D above B after B was settled is refused as stale and writes no row", async () => {
		const g = await group("stale settled");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.B }, data: { settledAt: at(5000) } });
		expect(await order(g)).toEqual(["A", "C", "D", "B"]);

		await expectStale(t, { threadIds: [t.D], groupId: g, beforeId: t.B });
		expect(await order(g)).toEqual(["A", "C", "D", "B"]);
	});

	it("Dropping D below B after B was archived is refused as stale and writes no row", async () => {
		const g = await group("stale archived");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.B }, data: { archivedAt: at(5000) } });
		expect(await order(g)).toEqual(["A", "C", "D"]);

		await expectStale(t, { threadIds: [t.D], groupId: g, afterId: t.B });
		expect(await order(g)).toEqual(["A", "C", "D"]);
	});

	it("Dropping P3 above P2 in Pinned after P2 was unpinned is refused as stale and writes no row", async () => {
		const g = await group("stale unpinned");
		const t = await seed(g, [
			["P1", 40, null, { pinnedAt: at(10), pinPosition: 1 }],
			["P2", 30, null, { pinnedAt: at(10), pinPosition: 2 }],
			["P3", 20, null, { pinnedAt: at(10), pinPosition: 3 }],
		]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.P2 }, data: { pinnedAt: null } });

		await expectStale(t, { threadId: t.P3, beforeId: t.P2 }, "/thread-groups/pin-order");
	});
});

describe("Undo after the app restarts", () => {
	it("Undo of a drag after a restart answers ended with nothing skipped and changes no row", async () => {
		const g = await group("undo after restart");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);
		const token = await drag([t.D], g, { beforeId: t.A });
		expect(await order(g)).toEqual(["D", "A", "B", "C"]);
		const before = await snapshot(Object.values(t));

		await pl.stop();
		await pl.boot();

		expect(await undo(token)).toEqual({ outcome: "ended", skipped: [] });
		expect(await snapshot(Object.values(t))).toEqual(before);
		expect(await order(g)).toEqual(["D", "A", "B", "C"]);
	}, 60_000);

	it("Restore of a deleted group after a restart answers ended, does not bring the group back and leaves its threads where ungrouping put them", async () => {
		const g = await group("restore after restart");
		const t = await seed(g, [["A", 40], ["B", 30]]);
		const res = await pl.api<{ restore: string }>(`/thread-groups/${g}`, { method: "DELETE" });
		expect(res.restore).toEqual(expect.any(String));
		const before = await snapshot(Object.values(t));
		expect(before.map((r) => r.groupId)).toEqual([null, null]);

		await pl.stop();
		await pl.boot();

		const restored = await pl.api<UndoResponse>("/thread-groups/restore", { method: "POST", body: { restore: res.restore } });
		expect(restored).toEqual({ outcome: "ended", skipped: [] });
		const prisma = await pl.prisma();
		expect(await prisma.threadGroup.findUnique({ where: { id: g } })).toBeNull();
		expect(await snapshot(Object.values(t))).toEqual(before);
	}, 60_000);
});
