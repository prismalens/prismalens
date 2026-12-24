// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import type {
	CreateThreadGroupInput,
	StartThreadInput,
	ThreadFeed,
	ThreadGroup,
	ThreadGroupInfo,
	ThreadGroupList,
	ThreadOrderResponse,
	UndoResponse,
} from "@prismalens/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { HarnessService } from "../../core/harness/harness.service.js";
import { requireReadyHarness } from "../../core/harness/ready-harness.js";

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

async function group(name: string, parentGroupId: string | null = null, position = 0): Promise<string> {
	const prisma = await pl.prisma();
	return (await prisma.threadGroup.create({ data: { name, position, parentGroupId } })).id;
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
	return prisma.investigation.findMany({ where: { id: { in: Object.values(ids) } }, orderBy: { id: "asc" } });
}

async function places(ids: Ids): Promise<Record<string, number | null>> {
	const rows = await rowsOf(ids);
	return Object.fromEntries(Object.entries(ids).map(([title, id]) => [title, rows.find((r) => r.id === id)?.listPosition ?? null]));
}

async function listed(): Promise<ThreadGroup[]> {
	return (await pl.api<ThreadGroupList>("/thread-groups")).groups;
}

async function info(id: string): Promise<ThreadGroup | undefined> {
	return (await listed()).find((g) => g.id === id);
}

/** The names on one level of the tree, in the order the list shows them. */
async function level(parent: string | null): Promise<string[]> {
	return (await listed())
		.filter((g) => g.parentGroupId === parent)
		.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
		.map((g) => g.name);
}

async function assign(ids: string[], groupId: string | null): Promise<string> {
	const res = await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: ids, groupId } });
	expect(res.undo).toEqual(expect.any(String));
	return res.undo as string;
}

async function ungroup(id: string, query = ""): Promise<string> {
	const res = await pl.api<{ restore: string }>(`/thread-groups/${id}${query}`, { method: "DELETE" });
	expect(res.restore).toEqual(expect.any(String));
	return res.restore;
}

const restore = (token: string) => pl.api<UndoResponse>("/thread-groups/restore", { method: "POST", body: { restore: token } });
const undo = (token: string) => pl.api<UndoResponse>("/thread-groups/undo", { method: "POST", body: { undo: token } });

async function move(id: string, body: Record<string, unknown>): Promise<ThreadGroupInfo> {
	return pl.api<ThreadGroupInfo>(`/thread-groups/${id}/move`, { method: "POST", body });
}

async function refusal(method: string, path: string, body?: unknown) {
	const res = await pl.fetchAs(method, path, body);
	const json = (await res.json()) as { data?: { reason?: string } };
	return { status: res.status, reason: json.data?.reason };
}

describe("Making, naming and listing groups", () => {
	it("A new group is first on its level, carries its trimmed name, colour and icon, and is listed with all five counts at 0", async () => {
		const first = await pl.api<{ group: ThreadGroupInfo; undo: string }>("/thread-groups", {
			method: "POST",
			body: { name: "  First  ", color: "#ff0000", icon: "star" } satisfies CreateThreadGroupInput,
		});
		const second = await pl.api<{ group: ThreadGroupInfo; undo: string }>("/thread-groups", { method: "POST", body: { name: "Second" } });
		const child = await pl.api<{ group: ThreadGroupInfo; undo: string }>("/thread-groups", {
			method: "POST",
			body: { name: "Child", parentGroupId: first.group.id },
		});

		expect(first.group).toEqual({
			id: first.group.id,
			name: "First",
			color: "#ff0000",
			icon: "star",
			parentGroupId: null,
			position: first.group.position,
		});
		expect(second.group.position).toBeLessThan(first.group.position);
		expect([child.group.name, child.group.parentGroupId, child.group.color, child.group.icon]).toEqual(["Child", first.group.id, null, null]);
		expect(await info(first.group.id)).toEqual({ ...first.group, threads: 0, asking: 0, failed: 0, settled: 0, pinned: 0 });
		expect(await level(null)).toEqual(["Second", "First"]);
		expect(await level(first.group.id)).toEqual(["Child"]);
	});

	it("A group made with threads takes them in unplaced, and its Undo puts them back in their group at their places and removes the group", async () => {
		const home = await group("Home");
		const t = await seed(home, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3]]);

		const made = await pl.api<{ group: ThreadGroupInfo; undo: string }>("/thread-groups", {
			method: "POST",
			body: { name: "Made", threadIds: [t.A, t.B] },
		});
		expect((await rowsOf({ A: t.A, B: t.B })).map((r) => r.groupId)).toEqual([made.group.id, made.group.id]);
		expect(await order(made.group.id)).toEqual(["A", "B"]);
		expect(await places(t)).toEqual({ A: null, B: null, C: 3 });

		expect(await undo(made.undo)).toEqual({ outcome: "undone", skipped: [] });
		expect(await info(made.group.id)).toBeUndefined();
		expect(await order(home)).toEqual(["A", "B", "C"]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3 });
	});

	it("Undo of a new group that has since gained a thread and a nested group keeps the group and names it as skipped", async () => {
		const made = await pl.api<{ group: ThreadGroupInfo; undo: string }>("/thread-groups", { method: "POST", body: { name: "Kept" } });
		const t = await seed(null, [["X", 10]]);
		await assign([t.X], made.group.id);
		const nested = await pl.api<{ group: ThreadGroupInfo }>("/thread-groups", { method: "POST", body: { name: "Nested", parentGroupId: made.group.id } });

		const res = await undo(made.undo);
		expect(res.skipped).toEqual([made.group.id]);
		expect((await info(made.group.id))?.name).toBe("Kept");
		expect((await info(nested.group.id))?.parentGroupId).toBe(made.group.id);
		expect(await order(made.group.id)).toEqual(["X"]);
	});

	it("Renaming changes only the name, a null colour clears it, and the other fields stay", async () => {
		const made = await pl.api<{ group: ThreadGroupInfo }>("/thread-groups", { method: "POST", body: { name: "Old", color: "red", icon: "star" } });

		const renamed = await pl.api<ThreadGroupInfo>(`/thread-groups/${made.group.id}`, { method: "PATCH", body: { name: "New" } });
		expect(renamed).toEqual({ ...made.group, name: "New" });
		const cleared = await pl.api<ThreadGroupInfo>(`/thread-groups/${made.group.id}`, { method: "PATCH", body: { color: null, icon: "moon" } });
		expect(cleared).toEqual({ ...made.group, name: "New", color: null, icon: "moon" });
	});
});

/** Tests that read the whole top level start with none of the groups made before them. */
const clearGroups = async () => (await pl.prisma()).threadGroup.deleteMany();

describe("Moving groups", () => {
	beforeEach(clearGroups);

	it("A group moved before another on its level takes the first place there, and one moved with no neighbour into another group goes first in it", async () => {
		const x = await group("X", null, 1);
		await group("Y", null, 2);
		const z = await group("Z", null, 3);
		const inner = await group("Inner", x, 1);

		await move(z, { parentGroupId: null, beforeId: x });
		expect(await level(null)).toEqual(["Z", "X", "Y"]);
		await move(z, { parentGroupId: x });
		expect(await level(null)).toEqual(["X", "Y"]);
		expect(await level(x)).toEqual(["Z", "Inner"]);
		expect((await info(inner))?.position).toBe(1);
	});

	it("A group moved after a neighbour on its level lands between that neighbour and the next one", async () => {
		const x = await group("X", null, 1);
		const y = await group("Y", null, 2);
		const z = await group("Z", null, 3);

		const moved = await move(x, { parentGroupId: null, afterId: y });
		expect(await level(null)).toEqual(["Y", "X", "Z"]);
		expect(moved.position).toBe(2.5);
		expect([(await info(y))?.position, (await info(z))?.position]).toEqual([2, 3]);
	});

	it("A group moved into itself, into its own child or under a group that sits under it is refused as a loop and nothing is written", async () => {
		const p = await group("P");
		const c = await group("C", p);
		const d = await group("D", c);
		const before = await listed();

		const results = [
			await refusal("POST", `/thread-groups/${p}/move`, { parentGroupId: p }),
			await refusal("POST", `/thread-groups/${p}/move`, { parentGroupId: c }),
			await refusal("POST", `/thread-groups/${p}/move`, { parentGroupId: d }),
		];
		expect(results).toEqual(Array(3).fill({ status: 409, reason: "loop" }));
		expect(await listed()).toEqual(before);
	});

	it("Two opposite moves leave the second refused as a loop: A under B, then B under A", async () => {
		const a = await group("A");
		const b = await group("B");

		await move(a, { parentGroupId: b });
		expect(await refusal("POST", `/thread-groups/${b}/move`, { parentGroupId: a })).toEqual({ status: 409, reason: "loop" });
		expect([(await info(a))?.parentGroupId, (await info(b))?.parentGroupId]).toEqual([b, null]);
	});
});

describe("Ungrouping", () => {
	beforeEach(clearGroups);

	it("Ungrouping a nested group puts its nested groups first on the level above, its threads there unplaced, and leaves every thread's updatedAt alone", async () => {
		const top = await group("Top", null, 1);
		const doomed = await group("Doomed", top, 2);
		await group("Sibling", top, 3);
		await group("Inner", doomed, 1);
		const mine = await seed(doomed, [["M1", 40, 1], ["M2", 30, 2]]);
		const there = await seed(top, [["T1", 20, 1]]);

		await ungroup(doomed);
		expect(await info(doomed)).toBeUndefined();
		expect(await level(top)).toEqual(["Inner", "Sibling"]);
		expect(await order(top)).toEqual(["M1", "M2", "T1"]);
		expect(await places({ ...mine, ...there })).toEqual({ M1: null, M2: null, T1: 1 });
		expect((await rowsOf(mine)).map((r) => r.updatedAt.toISOString())).toEqual(Array(2).fill(STAMP.toISOString()));
	});

	it("Ungrouping a top-level group leaves its threads in no group and its nested groups at the top, first", async () => {
		const other = await group("Other", null, 1);
		const doomed = await group("Doomed", null, 2);
		await group("Inner", doomed, 1);
		const mine = await seed(doomed, [["M1", 40, 1]]);

		await ungroup(doomed);
		expect(await level(null)).toEqual(["Inner", "Other"]);
		expect((await rowsOf(mine)).map((r) => [r.groupId, r.listPosition])).toEqual([[null, null]]);
		expect((await info(other))?.name).toBe("Other");
	});

	it("Ungrouping with ifEmpty is refused as not_empty for a group holding an archived thread, a settled one, or only a nested group, and writes nothing", async () => {
		const withArchived = await group("Archived inside");
		const withSettled = await group("Settled inside");
		const withNested = await group("Nested inside");
		await group("Child", withNested);
		const a = await seed(withArchived, [["Arch", 10, null, { archivedAt: at(5000) }]]);
		const s = await seed(withSettled, [["Done", 10, null, { settledAt: at(5000) }]]);
		const before = [await listed(), await rowsOf(a), await rowsOf(s)];

		const results = [
			await refusal("DELETE", `/thread-groups/${withArchived}?ifEmpty=true`),
			await refusal("DELETE", `/thread-groups/${withSettled}?ifEmpty=true`),
			await refusal("DELETE", `/thread-groups/${withNested}?ifEmpty=true`),
		];
		expect(results).toEqual(Array(3).fill({ status: 409, reason: "not_empty" }));
		expect([await listed(), await rowsOf(a), await rowsOf(s)]).toEqual(before);
	});

	it("Ungrouping an empty group with ifEmpty removes it", async () => {
		const empty = await group("Empty");

		await ungroup(empty, "?ifEmpty=true");
		expect(await info(empty)).toBeUndefined();
	});
});

describe("Restoring a deleted group", () => {
	it("Restore brings back the same group with its id, its nested group and its hand order, and leaves every thread's updatedAt alone", async () => {
		const top = await group("Top", null, 1);
		const doomed = await group("Doomed", top, 2);
		const inner = await group("Inner", doomed, 1);
		const t = await seed(doomed, [["A", 40, 1], ["B", 30, 2], ["C", 20, 3], ["D", 10, 4]]);
		const before = await info(doomed);

		const token = await ungroup(doomed);
		expect(await order(doomed)).toEqual([]);
		expect(await restore(token)).toEqual({ outcome: "undone", skipped: [] });

		expect(await info(doomed)).toEqual({ ...before, position: (await info(doomed))?.position });
		expect(await level(top)).toEqual(["Doomed"]);
		expect((await info(inner))?.parentGroupId).toBe(doomed);
		expect(await order(doomed)).toEqual(["A", "B", "C", "D"]);
		expect(await places(t)).toEqual({ A: 1, B: 2, C: 3, D: 4 });
		expect((await rowsOf(t)).map((r) => r.updatedAt.toISOString())).toEqual(Array(4).fill(STAMP.toISOString()));
	});

	it("Restore of a group whose parent was deleted since puts it at the top level", async () => {
		const parent = await group("Parent");
		const child = await group("Child", parent);

		const token = await ungroup(child);
		await ungroup(parent);
		expect(await restore(token)).toEqual({ outcome: "undone", skipped: [] });
		expect((await info(child))?.parentGroupId).toBeNull();
	});

	it("A drag of another group's threads, and a move of another group, between the delete and the Restore do not stop it", async () => {
		const doomed = await group("Doomed", null, 1);
		const other = await group("Other", null, 2);
		const third = await group("Third", null, 3);
		const t = await seed(doomed, [["A", 40, 1], ["B", 30, 2]]);
		const o = await seed(other, [["O1", 40, 1], ["O2", 30, 2]]);

		const token = await ungroup(doomed);
		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [o.O2], groupId: other, beforeId: o.O1 } });
		await move(third, { parentGroupId: null, beforeId: other });

		expect(await restore(token)).toEqual({ outcome: "undone", skipped: [] });
		expect(await order(doomed)).toEqual(["A", "B"]);
		expect(await order(other)).toEqual(["O2", "O1"]);
		expect(await places(t)).toEqual({ A: 1, B: 2 });
	});

	it("Restore leaves a thread that was moved to another group after the delete where it is", async () => {
		const doomed = await group("Doomed");
		const elsewhere = await group("Elsewhere");
		const t = await seed(doomed, [["A", 40, 1], ["B", 30, 2]]);

		const token = await ungroup(doomed);
		await assign([t.B], elsewhere);
		expect((await restore(token)).outcome).toBe("undone");
		expect(await order(doomed)).toEqual(["A"]);
		expect(await order(elsewhere)).toEqual(["B"]);
	});
});

describe("Counts on a group", () => {
	type Facts = { askKind?: "permission" | "question"; over?: Record<string, unknown>; wake?: Record<string, unknown> };

	/** One thread in the status a row gives it, so the group's counts read what the feed reads. */
	async function threadIn(groupId: string, title: string, minute: number, facts: Facts = {}): Promise<string> {
		const prisma = await pl.prisma();
		const id = (await seed(groupId, [[title, minute, null, facts.over]]))[title]!;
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
				data: { investigationId: id, kind: "limit", at: at(minute), reason: "limit", state: "pending", payload: "{}", ...facts.wake },
			});
		return id;
	}

	async function statusesOf(groupId: string): Promise<Record<string, string | undefined>> {
		const res = await feed(`groupId=${groupId}&limit=100`);
		return Object.fromEntries(res.units.flatMap((u) => u.threads).map((t) => [t.title ?? "", t.state?.status]));
	}

	const counts = (g: ThreadGroup | undefined) => g && { threads: g.threads, asking: g.asking, failed: g.failed, settled: g.settled, pinned: g.pinned };

	it("Counts read each status exactly: questions and approvals ask; an unseen failure, a block, an interruption and a limit that cannot resume itself fail; a seen failure and a limit that resumes itself do neither", async () => {
		const g = await group("Counted");
		const failedUnseen = { status: "failed", lastTurnOutcome: "error", lastVisitedAt: null };
		await threadIn(g, "approval", 10, { askKind: "permission" });
		await threadIn(g, "question", 11, { askKind: "question" });
		await threadIn(g, "failedUnseen", 12, { over: failedUnseen });
		await threadIn(g, "failedSeen", 13, { over: { status: "failed", lastTurnOutcome: "error" } });
		await threadIn(g, "blocked", 14, { wake: { payload: JSON.stringify({ blocked: true }) } });
		await threadIn(g, "interrupted", 15, { over: { cutTurnId: randomUUID(), cutCause: "restart" } });
		await threadIn(g, "limitedResumes", 16, { over: { limitResetsAt: at(99999) }, wake: {} });
		await threadIn(g, "limitedStuck", 17, { over: { limitResetsAt: at(99999), autoResume: false }, wake: {} });
		await threadIn(g, "done", 18);

		expect(await statusesOf(g)).toEqual({
			approval: "approval",
			question: "question",
			failedUnseen: "failed",
			failedSeen: "failed",
			blocked: "blocked",
			interrupted: "interrupted",
			limitedResumes: "limited",
			limitedStuck: "limited",
			done: "done",
		});
		expect(counts(await info(g))).toEqual({ threads: 9, asking: 2, failed: 4, settled: 0, pinned: 0 });
	});

	it("A group with no threads, with only settled ones, only pinned ones and only archived ones, counts exactly those", async () => {
		const empty = await group("Empty");
		const onlySettled = await group("Only settled");
		const onlyPinned = await group("Only pinned");
		const onlyArchived = await group("Only archived");
		await seed(onlySettled, [["S1", 10, null, { settledAt: at(5000) }], ["S2", 11, null, { settledAt: at(5000), pinnedAt: at(5000) }]]);
		await threadIn(onlyPinned, "P1", 10, { over: { pinnedAt: at(5000) } });
		await threadIn(onlyPinned, "P2", 11, { askKind: "permission", over: { pinnedAt: at(5000) } });
		await threadIn(onlyPinned, "P3", 12, { over: { status: "failed", lastTurnOutcome: "error", lastVisitedAt: null, pinnedAt: at(5000) } });
		await seed(onlyArchived, [["Ar1", 10, null, { archivedAt: at(5000) }], ["Ar2", 11, null, { archivedAt: at(5000), settledAt: at(5000) }]]);

		const all = await listed();
		const of = (id: string) => counts(all.find((x) => x.id === id));
		expect(of(empty)).toEqual({ threads: 0, asking: 0, failed: 0, settled: 0, pinned: 0 });
		expect(of(onlySettled)).toEqual({ threads: 0, asking: 0, failed: 0, settled: 2, pinned: 0 });
		expect(of(onlyPinned)).toEqual({ threads: 0, asking: 0, failed: 0, settled: 0, pinned: 3 });
		expect(of(onlyArchived)).toEqual({ threads: 0, asking: 0, failed: 0, settled: 0, pinned: 0 });
	});

	it("A question older than 500 other threads in its group is counted, and found by groupId with the needs section", async () => {
		const g = await group("Busy");
		await threadIn(g, "OldQuestion", 1, { askKind: "question" });
		const prisma = await pl.prisma();
		await prisma.investigation.createMany({
			data: Array.from({ length: 520 }, (_, i) => ({
				kind: "chat",
				status: "completed",
				title: `Filler ${i}`,
				lastTurnOutcome: "answered",
				autoSettle: "never",
				createdAt: at(10 + i),
				lastActivityAt: at(10 + i),
				lastVisitedAt: SEEN,
				// Newer than the question's, so a feed that reads the 500 newest rows misses it.
				updatedAt: at(10 + i),
				groupId: g,
			})),
		});

		expect(counts(await info(g))).toEqual({ threads: 521, asking: 1, failed: 0, settled: 0, pinned: 0 });
		const needs = await feed(`groupId=${g}&section=needs&limit=100`);
		expect(needs.units.flatMap((u) => u.threads).map((t) => t.title)).toEqual(["OldQuestion"]);
	}, 60_000);
});

describe("Starting a thread in a group", () => {
	// The first start in a process waits for the agent check, about 8 s on CI; later starts reuse its answer.
	beforeAll(async () => {
		await requireReadyHarness(pl.resolve<HarnessService>(HarnessService)!);
	}, 60_000);

	const start = (body: Partial<StartThreadInput> & { attemptId: string }) =>
		pl.api<{ investigationId: string; groupId?: string | null }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "hello", accessLevel: "supervised", ...body },
		});

	const placeOf = async (id: string) =>
		(await pl.prisma()).investigation.findUniqueOrThrow({ where: { id }, select: { groupId: true, listPosition: true } });

	it("A thread started in a group answers that group and lists in it unplaced", async () => {
		const g = await group("Starting");

		const started = await start({ attemptId: randomUUID(), groupId: g });

		expect(started.groupId).toBe(g);
		expect(await placeOf(started.investigationId)).toEqual({ groupId: g, listPosition: null });
		expect((await info(g))?.threads).toBe(1);
	});

	it("A start in a group that is gone answers null and joins none", async () => {
		const other = await group("Still here");
		const gone = await group("Gone");
		await (await pl.prisma()).threadGroup.delete({ where: { id: gone } });

		const started = await start({ attemptId: randomUUID(), groupId: gone });

		expect(started.groupId).toBeNull();
		expect(await placeOf(started.investigationId)).toEqual({ groupId: null, listPosition: null });
		expect((await info(other))?.threads).toBe(0);
	});

	it("A retry of a start answers the group the thread is in now and never changes its membership, also after the group was gone and after a move", async () => {
		const target = await group("Target");
		const moved = await group("Moved to");
		const gone = await group("Gone");
		await (await pl.prisma()).threadGroup.delete({ where: { id: gone } });
		const attemptId = randomUUID();
		const prisma = await pl.prisma();

		const first = await start({ attemptId, groupId: gone });
		const retry = await start({ attemptId, groupId: target });
		expect([first.groupId, retry.investigationId, retry.groupId]).toEqual([null, first.investigationId, null]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: first.investigationId } })).groupId).toBeNull();

		await assign([first.investigationId], moved);
		const again = await start({ attemptId, groupId: target });
		expect([again.investigationId, again.groupId]).toEqual([first.investigationId, moved]);
		expect((await prisma.investigation.findUniqueOrThrow({ where: { id: first.investigationId } })).groupId).toBe(moved);
	});
});

describe("A thread continued from a sub-agent", () => {
	/** A grouped thread's record of one finished sub-agent. */
	async function subagentIn(id: string, sessionId: string) {
		const prisma = await pl.prisma();
		const events = [
			{ kind: "subagent", sessionId, phase: "started", title: "Helper", task: "Find the cause", state: "running" },
			{ kind: "subagent", sessionId, phase: "state", state: "completed" },
		];
		await prisma.investigationEvent.createMany({
			data: events.map((e, seq) => ({
				investigationId: id,
				seq,
				branchId: "run",
				createdAt: at(1),
				event: JSON.stringify({ runId: id, branchId: "run", label: null, seq, ts: at(1).toISOString(), path: [], ...e }),
			})),
		});
		await prisma.subagentSession.create({
			data: { investigationId: id, sessionId, title: "Helper", task: "Find the cause", state: "completed", endedAt: at(1) },
		});
	}

	it("Joins no group and stands above the hand-placed ungrouped threads, leaves the source's group as it was, and can be dragged into it", async () => {
		const g = await group("Has the source");
		const t = await seed(g, [["A", 10, 1, { harness: "claude-code" }], ["B", 9, 2], ["C", 8, 3]]);
		await seed(null, [["Placed by hand", 20, 1]]);
		await subagentIn(t.A!, "helper-1");
		const before = await rowsOf(t);

		const { investigationId: id } = await pl.api<{ investigationId: string }>(`/threads/${t.A}/subagents/helper-1/continue`, { method: "POST" });

		const opened = { Helper: id };
		expect((await rowsOf(opened)).map((r) => [r.parentId, r.groupId, r.listPosition, r.pinPosition])).toEqual([[t.A, null, null, null]]);
		const ungrouped = await order("none");
		expect(ungrouped.filter((title) => title === "Helper" || title === "Placed by hand")).toEqual(["Helper", "Placed by hand"]);
		expect(await order(g)).toEqual(["A", "B", "C"]);
		expect(await rowsOf(t)).toEqual(before);

		await pl.api<ThreadOrderResponse>("/thread-groups/assign", { method: "POST", body: { threadIds: [id], groupId: g, beforeId: t.B } });
		expect(await order(g)).toEqual(["A", "Helper", "B", "C"]);
	});
});
