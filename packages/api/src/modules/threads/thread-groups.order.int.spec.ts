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
type Ids = Record<string, string>;

async function group(name: string): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position: 0 } })).id;
}

/** Quiet, seen threads created `minute` minutes after a fixed time, which the feed reads as their activity; the newest shows first. */
async function seed(groupId: string | null, rows: Row[]): Promise<Ids> {
	const prisma = await pl.prisma();
	const ids: Ids = {};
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

async function feed(query: string): Promise<ThreadFeed> {
	return pl.api<ThreadFeed>(`/threads/feed?${query}`);
}

async function order(list: string): Promise<string[]> {
	const res = await feed(`groupId=${list}&limit=100`);
	return res.units.flatMap((u) => u.threads).map((t) => t.title ?? "");
}

async function rowsOf(ids: Ids) {
	const prisma = await pl.prisma();
	// One read by id each: a list read leaves out a removed project's threads.
	return Promise.all(Object.values(ids).sort().map((id) => prisma.investigation.findUniqueOrThrow({ where: { id } })));
}

async function places(ids: Ids): Promise<Record<string, number | null>> {
	const rows = await rowsOf(ids);
	return Object.fromEntries(Object.entries(ids).map(([title, id]) => [title, rows.find((r) => r.id === id)?.listPosition ?? null]));
}

type Side = { beforeId?: string; afterId?: string };

function assignRaw(ids: string[], groupId: string | null, side: Side = {}) {
	return pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: ids, groupId, ...side } });
}

async function drag(ids: string[], groupId: string | null, side: Side = {}): Promise<string> {
	const res = await assignRaw(ids, groupId, side);
	expect(res.undo).toEqual(expect.any(String));
	return res.undo as string;
}

const undo = (token: string) => pl.api<UndoResponse>("/thread-groups/undo", { method: "POST", body: { undo: token } });

async function refusal(path: string, body: unknown) {
	const res = await pl.fetchAs("POST", path, body);
	const json = (await res.json()) as { data?: { reason?: string } };
	return { status: res.status, reason: json.data?.reason };
}

describe("Where a dropped thread lands among unplaced and placed threads", () => {
	it("A drop below the last placed thread gives the dropped one the next whole place and leaves the unplaced thread above it unplaced", async () => {
		const g = await group("below the last");
		const t = await seed(g, [["U1", 60], ["U2", 50], ["P1", 30, 1], ["P2", 20, 2], ["P3", 10, 3]]);
		expect(await order(g)).toEqual(["U1", "U2", "P1", "P2", "P3"]);

		await drag([t.U2], g, { afterId: t.P3 });
		expect(await order(g)).toEqual(["U1", "P1", "P2", "P3", "U2"]);
		expect(await places(t)).toEqual({ U1: null, U2: 4, P1: 1, P2: 2, P3: 3 });
	});

	it("A drop on the line between the unplaced and the placed threads puts the dropped one before the first placed thread and leaves the other unplaced thread unplaced", async () => {
		const g = await group("on the line");
		const t = await seed(g, [["U1", 60], ["U2", 50], ["P1", 30, 1], ["P2", 20, 2]]);

		await drag([t.U1], g, { afterId: t.U2 });
		const after = await places(t);
		expect(await order(g)).toEqual(["U2", "U1", "P1", "P2"]);
		expect([after.U2, after.P1, after.P2]).toEqual([null, 1, 2]);
		expect(after.U1).toBeLessThan(1);
	});

	it("A drop between two placed threads takes the middle of its neighbour's place and the next place any row holds, an archived row's included, and leaves that row's place alone", async () => {
		const g = await group("hidden place reserved");
		const t = await seed(g, [
			["P1", 40, 1],
			["Hidden", 35, 2, { archivedAt: at(5000) }],
			["P2", 30, 3],
			["P3", 20, 4],
		]);

		await drag([t.P3], g, { afterId: t.P1 });
		expect(await order(g)).toEqual(["P1", "P3", "P2"]);
		expect(await places(t)).toEqual({ P1: 1, Hidden: 2, P2: 3, P3: 1.5 });
	});

	it("A removed project's thread keeps its place reserved: a drop beside its neighbour lands below that place, and the thread is untouched", async () => {
		const prisma = await pl.prisma();
		const project = await prisma.repository.create({
			data: { fullName: "acme/gone", url: "https://example.com/acme/gone", removedAt: at(1) },
		});
		const g = await group("removed project");
		const t = await seed(g, [
			["A", 40, 1],
			["Gone", 35, 2, { repositoryId: project.id }],
			["B", 30, 3],
			["X", 20, 10],
		]);
		const gone = await rowsOf({ Gone: t.Gone });

		await drag([t.X], g, { afterId: t.A });
		expect(await order(g)).toEqual(["A", "X", "B"]);
		expect(await places(t)).toEqual({ A: 1, Gone: 2, B: 3, X: 1.5 });
		expect(await rowsOf({ Gone: t.Gone })).toEqual(gone);
	});

	it("A first drag above an unplaced thread places every shown unplaced thread in its screen order above the placed one, and keeps the placed thread's place", async () => {
		const g = await group("first drag");
		const t = await seed(g, [["U1", 60], ["U2", 50], ["U3", 40], ["P1", 30, 1]]);
		expect(await order(g)).toEqual(["U1", "U2", "U3", "P1"]);

		await drag([t.U3], g, { beforeId: t.U1 });
		expect(await order(g)).toEqual(["U3", "U1", "U2", "P1"]);
		const after = await places(t);
		const inScreenOrder = [after.U3, after.U1, after.U2, after.P1] as number[];
		expect(after.P1).toBe(1);
		expect(inScreenOrder).toEqual([...inScreenOrder].sort((a, b) => a - b));
		expect(new Set(inScreenOrder).size).toBe(4);
	});

	it("The same gap named by beforeId in one group and by afterId in another gives the same places", async () => {
		const g1 = await group("named by after");
		const g2 = await group("named by before");
		const a = await seed(g1, [["A", 40, 1], ["B", 30, 2], ["X", 20, 10]]);
		const b = await seed(g2, [["A", 40, 1], ["B", 30, 2], ["X", 20, 10]]);

		await drag([a.X], g1, { afterId: a.A });
		await drag([b.X], g2, { beforeId: b.B });
		expect(await places(a)).toEqual({ A: 1, B: 2, X: 1.5 });
		expect(await places(b)).toEqual({ A: 1, B: 2, X: 1.5 });
		expect(await order(g1)).toEqual(["A", "X", "B"]);
		expect(await order(g2)).toEqual(["A", "X", "B"]);
	});

	it("Two threads dragged together below the same thread share the gap evenly in their own order", async () => {
		const g = await group("dragged together");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 4], ["X", 20, 10], ["Y", 10, 11]]);

		await drag([t.X, t.Y], g, { afterId: t.A });
		expect(await order(g)).toEqual(["A", "X", "Y", "B"]);
		expect(await places(t)).toEqual({ A: 1, X: 2, Y: 3, B: 4 });
	});

	it("A drop where the thread already is changes nothing and answers no Undo", async () => {
		const g = await group("no change");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);
		const before = await rowsOf(t);

		const res = await assignRaw([t.B], g, { afterId: t.A });
		expect(res).toEqual({ undo: null });
		expect(await rowsOf(t)).toEqual(before);
	});
});

describe("Drops into one gap and two moves at once", () => {
	it("Sixty drops into the gap after A leave the same order before and after the renumber, each time, and end with distinct whole places", async () => {
		const g = await group("renumber");
		const movers = Array.from({ length: 60 }, (_, i): Row => [`M${i + 1}`, 10 + i, 10 + i]);
		const t = await seed(g, [["A", 500, 1], ["B", 400, 2], ...movers]);

		const titles = movers.map((m) => m[0]);
		const seen: string[][] = [];
		for (const title of titles) {
			await drag([t[title]!], g, { afterId: t.A });
			seen.push(await order(g));
		}
		const expected = titles.map((_, k) => ["A", ...titles.slice(0, k + 1).reverse(), "B", ...titles.slice(k + 1)]);
		expect(seen).toEqual(expected);

		const final = await places(t);
		const placed = (await order(g)).map((title) => final[title] as number);
		expect(placed).toEqual([...placed].sort((a, b) => a - b));
		expect(new Set(placed).size).toBe(62);
	}, 90_000);

	it("Two threads dropped into the same gap at the same time both land, in two distinct places between A and B", async () => {
		const g = await group("two at once");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["X", 20, 10], ["Y", 10, 11]]);

		const [x, y] = await Promise.all([assignRaw([t.X], g, { afterId: t.A }), assignRaw([t.Y], g, { afterId: t.A })]);
		expect([x.undo, y.undo]).toEqual([expect.any(String), expect.any(String)]);

		const final = await order(g);
		const p = await places(t);
		expect([final[0], final[3]]).toEqual(["A", "B"]);
		expect(final.slice(1, 3).sort()).toEqual(["X", "Y"]);
		expect(new Set(Object.values(p)).size).toBe(4);
		expect([p.A, p.B]).toEqual([1, 2]);
	});
});

describe("What a move leaves alone", () => {
	it("Reordering one group leaves the places of the ungrouped threads, of another group and of Pinned as they were", async () => {
		const g = await group("being reordered");
		const other = await group("other group");
		const t = await seed(g, [
			["A", 40, 1],
			["B", 30, 2],
			["C", 20, 3],
			["Pin", 10, 4, { pinnedAt: at(10), pinPosition: 5 }],
		]);
		const o = await seed(other, [["O1", 40, 1], ["O2", 30, 2]]);
		const n = await seed(null, [["N1", 40, 1], ["N2", 30, 2]]);
		const untouched = { ...o, ...n };
		const before = await rowsOf(untouched);

		await drag([t.C], g, { beforeId: t.A });
		expect(await order(g)).toEqual(["C", "A", "B", "Pin"]);
		expect(await rowsOf(untouched)).toEqual(before);
		const pin = (await rowsOf({ Pin: t.Pin }))[0]!;
		expect([pin.listPosition, pin.pinPosition]).toEqual([4, 5]);
	});

	it("A move with no neighbour into another group clears the place there, lists the thread on top, and leaves the old group's other places", async () => {
		const g = await group("leaving");
		const h = await group("arriving");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);
		const h1 = await seed(h, [["H1", 50, 1], ["H2", 10]]);

		await drag([t.B], h);
		expect(await order(g)).toEqual(["A", "C"]);
		expect(await order(h)).toEqual(["B", "H2", "H1"]);
		expect({ ...(await places(t)), ...(await places(h1)) }).toEqual({ A: 1, B: null, C: 3, H1: 1, H2: null });
	});

	it("A settled thread keeps its place through other threads' drags and returns to it when it is unsettled", async () => {
		const g = await group("settled keeps place");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.B }, data: { settledAt: at(5000) } });
		expect(await order(g)).toEqual(["A", "C", "D", "B"]);

		await drag([t.D], g, { afterId: t.A });
		expect(await order(g)).toEqual(["A", "D", "C", "B"]);
		expect((await places(t)).B).toBe(2);

		await prisma.investigation.update({ where: { id: t.B }, data: { settledAt: null } });
		expect(await order(g)).toEqual(["A", "D", "B", "C"]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3, D: 1.5 });
	});

	it("After a drag, a group's feed lists the hand order page by page, settled threads last, and a section filter keeps that order", async () => {
		const g = await group("paging");
		const t = await seed(g, [["A", 10, 1], ["B", 20, 2], ["C", 30, 3], ["D", 40, 4], ["E", 50, 5], ["S", 60, 6, { settledAt: at(5000) }]]);

		await drag([t.E], g, { afterId: t.A });
		const titles = (f: ThreadFeed) => f.units.flatMap((u) => u.threads).map((x) => x.title);
		const first = await feed(`groupId=${g}&limit=2`);
		const second = await feed(`groupId=${g}&limit=2&cursor=${first.nextCursor}`);
		const third = await feed(`groupId=${g}&limit=2&cursor=${second.nextCursor}`);
		const active = await feed(`groupId=${g}&section=active&limit=100`);

		expect([titles(first), titles(second), titles(third), third.nextCursor]).toEqual([["A", "E"], ["B", "C"], ["D", "S"], null]);
		expect(titles(active)).toEqual(["A", "E", "B", "C", "D"]);
	});
});

describe("Undo after a newer change to the same thread", () => {
	it("Undo of a drag after the same thread was dragged again leaves the newer order and names the thread as skipped", async () => {
		const g = await group("newer drag");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);

		const first = await drag([t.D], g, { beforeId: t.A });
		await drag([t.D], g, { afterId: t.B });
		expect(await order(g)).toEqual(["A", "B", "D", "C"]);

		expect(await undo(first)).toEqual({ outcome: "changed", skipped: [t.D] });
		expect(await order(g)).toEqual(["A", "B", "D", "C"]);
	});

	it("Undo of a move into a group after the thread was dragged inside that group leaves it in the group at its newer place", async () => {
		const g = await group("newer drag, from");
		const h = await group("newer drag, inside");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2]]);
		const h1 = await seed(h, [["H1", 50, 1], ["H2", 40, 2]]);

		const into = await drag([t.B], h, { afterId: h1.H1 });
		await drag([t.B], h, { afterId: h1.H2 });
		expect(await order(h)).toEqual(["H1", "H2", "B"]);

		expect(await undo(into)).toEqual({ outcome: "changed", skipped: [t.B] });
		expect(await order(h)).toEqual(["H1", "H2", "B"]);
		expect(await order(g)).toEqual(["A"]);
	});

	it("Undo of a move into a group after the thread was moved away and back leaves it where the later moves put it", async () => {
		const g = await group("away and back, from");
		const h = await group("away and back, to");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);

		const away = await drag([t.B], h);
		await drag([t.B], g, { afterId: t.C });
		expect(await order(g)).toEqual(["A", "C", "B"]);

		expect(await undo(away)).toEqual({ outcome: "changed", skipped: [t.B] });
		expect(await order(g)).toEqual(["A", "C", "B"]);
		expect(await order(h)).toEqual([]);
	});

	it("A thread dragged out of a placed group and then Undone returns to its old place in that group", async () => {
		const g = await group("out and back");
		const h = await group("out and back, target");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);

		const out = await drag([t.B], h);
		expect(await order(g)).toEqual(["A", "C"]);
		expect(await order(h)).toEqual(["B"]);

		expect(await undo(out)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["A", "B", "C"]);
		expect(await order(h)).toEqual([]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3 });
	});

	it("Undo of a drag made before Sort by activity does nothing: the sort stays and the dragged thread is named as skipped", async () => {
		const g = await group("sort after drag");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);

		const dragged = await drag([t.D], g, { beforeId: t.A });
		const sort = await pl.api<ThreadOrderResponse>("/thread-groups/unorder", { method: "POST", body: { list: g } });
		expect(sort.undo).toEqual(expect.any(String));
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);

		expect(await undo(dragged)).toEqual({ outcome: "changed", skipped: [t.D] });
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);
		expect(await places(t)).toEqual({ A: null, B: null, C: null, D: null });
	});

	it("Two threads dragged together go back together on Undo, each to its own earlier place", async () => {
		const g = await group("together back");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);

		const both = await drag([t.B, t.D], g, { beforeId: t.A });
		expect(await order(g)).toEqual(["B", "D", "A", "C"]);

		expect(await undo(both)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(g)).toEqual(["A", "B", "C", "D"]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3, D: 4 });
	});

	it("A thread dropped into the spot another one left, then Undo of the first move, give two distinct places", async () => {
		const g = await group("spot taken");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["X", 10, 9]]);

		const move = await drag([t.B], g, { afterId: t.C });
		await drag([t.X], g, { afterId: t.A });
		expect(await order(g)).toEqual(["A", "X", "C", "B"]);

		expect(await undo(move)).toEqual({ outcome: "undone", skipped: [] });
		const p = await places(t);
		expect(await order(g)).toEqual(["A", "X", "B", "C"]);
		expect(p.B).not.toBe(p.X);
		expect(new Set(Object.values(p)).size).toBe(4);
	});

	it("First drag, then a second drag of another thread, then Undo of the first: the first thread returns to where it started", async () => {
		const g = await group("first then second");
		const t = await seed(g, [["A", 40], ["B", 30], ["C", 20], ["D", 10]]);

		const first = await drag([t.D], g, { beforeId: t.A });
		await drag([t.C], g, { beforeId: t.D });
		expect(await order(g)).toEqual(["C", "D", "A", "B"]);

		expect((await undo(first)).outcome).toBe("undone");
		expect(await order(g)).toEqual(["C", "A", "B", "D"]);
	});

	it("Undo of a drag after a renumber of its list is skipped and names the thread", async () => {
		const g = await group("renumber between");
		const movers = Array.from({ length: 60 }, (_, i): Row => [`M${i + 1}`, 10 + i, 10 + i]);
		const t = await seed(g, [["A", 500, 1], ["B", 400, 2], ["Z", 300, 3], ...movers]);

		const first = await drag([t.Z], g, { afterId: t.A });
		for (const [title] of movers) await assignRaw([t[title]!], g, { afterId: t.A });

		const res = await undo(first);
		expect(res).toEqual({ outcome: "changed", skipped: [t.Z] });
	}, 90_000);
});

describe("Stale neighbours the other tests do not cover", () => {
	it("Dropping a thread beside one that moved to another group is refused as stale and writes no row", async () => {
		const g = await group("neighbour left");
		const h = await group("neighbour went to");
		const t = await seed(g, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);
		const prisma = await pl.prisma();
		await prisma.investigation.update({ where: { id: t.B }, data: { groupId: h } });
		const before = await rowsOf(t);

		expect(await refusal("/thread-groups/assign", { threadIds: [t.C], groupId: g, beforeId: t.B })).toEqual({ status: 409, reason: "stale" });
		expect(await rowsOf(t)).toEqual(before);
	});
});

describe("Moving a thread within Pinned", () => {
	it("A drop below the first pinned thread takes the middle of its pin place and the next one, and leaves the thread's group place alone", async () => {
		const g = await group("pinned order");
		const t = await seed(g, [
			["PO1", 40, 7, { pinnedAt: at(10), pinPosition: 1 }],
			["PO2", 30, 8, { pinnedAt: at(10), pinPosition: 2 }],
			["PO3", 20, 9, { pinnedAt: at(10), pinPosition: 3 }],
		]);

		const res = await pl.api<ThreadOrderResponse>("/thread-groups/pin-order", { method: "POST", body: { threadId: t.PO3, afterId: t.PO1 } });
		expect(res.undo).toEqual(expect.any(String));
		const rows = await rowsOf(t);
		const byTitle = Object.fromEntries(rows.map((r) => [r.title, [r.pinPosition, r.listPosition]]));
		expect(byTitle).toEqual({ PO1: [1, 7], PO2: [2, 8], PO3: [1.5, 9] });
		expect(rows.map((r) => r.updatedAt.toISOString())).toEqual(Array(3).fill(STAMP.toISOString()));
	});

	it("Undo of a Pinned drag puts the thread's earlier pin place back", async () => {
		const g = await group("pinned undo");
		const t = await seed(g, [
			["PO1", 40, null, { pinnedAt: at(10), pinPosition: 1 }],
			["PO2", 30, null, { pinnedAt: at(10), pinPosition: 2 }],
			["PO3", 20, null, { pinnedAt: at(10), pinPosition: 3 }],
		]);

		const res = await pl.api<ThreadOrderResponse>("/thread-groups/pin-order", { method: "POST", body: { threadId: t.PO3, afterId: t.PO1 } });
		expect(await undo(res.undo as string)).toEqual({ outcome: "undone", skipped: [] });
		const rows = await rowsOf(t);
		expect(Object.fromEntries(rows.map((r) => [r.title, r.pinPosition]))).toEqual({ PO1: 1, PO2: 2, PO3: 3 });
	});
});
