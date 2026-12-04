// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ThreadFeedQuerySchema, ThreadSettingsSchema } from "@prismalens/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import { ThreadsService } from "./threads.service.js";

// The commit count runs git; this suite only checks which rows carry it.
const commits = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock("../investigations/branch-commits.js", () => ({
	workspaceCommits: async (ws: { cwd: string } | null) => {
		commits.calls.push(ws);
		return ws?.cwd === "/work/fix" ? 3 : null;
	},
}));

const NOW = new Date("2026-11-10T12:00:00Z");
let n = 0;
const uuid = () =>
	`00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

const incident = (over: Record<string, unknown> = {}) => ({
	id: uuid(),
	number: 7,
	title: "Checkout slow",
	severity: "high",
	status: "investigating",
	closedAt: null,
	service: { name: "checkout-api", displayName: null },
	...over,
});

const run = (over: Record<string, unknown> = {}) => ({
	id: uuid(),
	incidentId: null,
	serviceId: null,
	scheduleId: null,
	repositoryId: null,
	status: "completed",
	kind: "chat",
	title: "A thread",
	accessLevel: null,
	harness: null,
	model: null,
	effort: null,
	startedAt: null,
	completedAt: null,
	rootCause: null,
	error: null,
	awaitingApprovalAt: null,
	lastTurnOutcome: "answered",
	lastVisitedAt: new Date("2026-11-10T11:59:00Z"),
	settledAt: null,
	origin: "local",
	schemaVersion: 1,
	createdAt: new Date("2026-11-10T11:00:00Z"),
	updatedAt: new Date("2026-11-10T11:00:00Z"),
	incident: null,
	repository: null,
	service: null,
	...over,
});

type FeedRow = ReturnType<typeof run> & {
	wakes?: { state: string }[];
	cronJobs?: { nextAt: Date | null; pendingSince: Date | null }[];
	prSubscriptions?: { state: string }[];
	pendingActions?: { state: string }[];
};

/** Outstanding work, the same cases as `OUTSTANDING` (#1334 L2). */
function owesWork(row: FeedRow): boolean {
	if (row.status === "pending" || row.status === "running") return true;
	if (row.wakes?.some((w) => w.state === "pending")) return true;
	if (row.cronJobs?.some((c) => c.nextAt !== null || c.pendingSince !== null)) return true;
	if (row.prSubscriptions?.some((s) => s.state === "active" || s.state === "disconnected")) return true;
	if (row.pendingActions?.some((a) => a.state === "pending" || a.state === "approved" || a.state === "executing"))
		return true;
	return false;
}

describe("ThreadsService feed, visit, settle (#1020)", () => {
	let feedRows: FeedRow[] = [];
	let prisma: {
		$transaction: ReturnType<typeof vi.fn>;
		threadWake: {
			updateMany: ReturnType<typeof vi.fn>;
			findMany: ReturnType<typeof vi.fn>;
		};
		prWatch: { deleteMany: ReturnType<typeof vi.fn> };
		investigation: {
			findMany: ReturnType<typeof vi.fn>;
			findUnique: ReturnType<typeof vi.fn>;
			updateMany: ReturnType<typeof vi.fn>;
		};
		investigationEvent: {
			groupBy: ReturnType<typeof vi.fn>;
			findFirst: ReturnType<typeof vi.fn>;
			findMany: ReturnType<typeof vi.fn>;
		};
		setting: {
			findUnique: ReturnType<typeof vi.fn>;
			upsert: ReturnType<typeof vi.fn>;
		};
	};
	let lifecycle: {
		block: ReturnType<typeof vi.fn>;
		descendants: ReturnType<typeof vi.fn>;
		preview: ReturnType<typeof vi.fn>;
		stopRunning: ReturnType<typeof vi.fn>;
		endProcesses: ReturnType<typeof vi.fn>;
		liveCount: ReturnType<typeof vi.fn>;
	};
	const service = () =>
		new ThreadsService(
			prisma as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ consume: async () => "none", withDrafts: async () => new Set() } as never,
			{ compose: async () => undefined } as never,
			{ rowGlyphs: async () => new Map() } as never,
			lifecycle as never,
		);
	const query = (over: Record<string, unknown> = {}) =>
		ThreadFeedQuerySchema.parse(over);

	beforeEach(() => {
		feedRows = [];
		lifecycle = {
			block: vi.fn(async (id: string) => [id]),
			descendants: vi.fn(async () => []),
			preview: vi.fn(async () => ({
				wakes: 0,
				watches: 0,
				crons: 0,
				children: 0,
				running: 0,
				worktrees: [],
			})),
			stopRunning: vi.fn(async () => {}),
			endProcesses: vi.fn(async () => 0),
			liveCount: vi.fn(async () => 0),
		};
		prisma = {
			$transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
			threadWake: {
				updateMany: vi.fn(async () => ({ count: 0 })),
				findMany: vi.fn(async () => []),
			},
			prWatch: { deleteMany: vi.fn(async () => ({ count: 0 })) },

			investigation: {
				findMany: vi.fn(async (args?: { where?: { id?: { in?: string[] }; OR?: unknown } }) => {
					const where = args?.where;
					if (where?.id?.in && where.OR)
						return feedRows.filter((r) => where.id?.in?.includes(r.id) && owesWork(r));
					if (where?.id?.in) return feedRows.filter((r) => where.id?.in?.includes(r.id));
					return feedRows;
				}),
				findUnique: vi.fn(async () => null),
				updateMany: vi.fn(async () => ({ count: 1 })),
			},
			investigationEvent: {
				groupBy: vi.fn(async () => []),
				findFirst: vi.fn(async () => null),
				findMany: vi.fn(async () => []),
			},
			setting: {
				findUnique: vi.fn(async () => null),
				upsert: vi.fn(async () => ({})),
			},
		};
	});

	it("lists every subject in sections, Needs you first, with counts", async () => {
		const inc = incident();
		const ask = run({
			status: "running",
			kind: "investigation",
			incidentId: inc.id,
			incident: inc,
			awaitingApprovalAt: new Date("2026-11-10T11:30:00Z"),
		});
		const project = run({
			repositoryId: uuid(),
			repository: {
				sourceKind: "url",
				url: "https://github.com/acme/shop",
				fullName: "acme/shop",
			},
		});
		const old = run({ createdAt: new Date("2026-11-01T00:00:00Z") });
		feedRows = [project, old, ask];
		const feed = await service().feed(query(), NOW);
		expect(feed.units.map((u) => [u.section, u.threads[0]?.id])).toEqual([
			["needs", ask.id],
			["active", project.id],
			["settled", old.id],
		]);
		expect(feed.counts).toEqual({
			needs: 1,
			active: 1,
			settled: 1,
			needsThreads: 1,
		});
		expect(feed.units[0]?.incident).toMatchObject({
			number: 7,
			severity: "high",
		});
		expect(feed.units[0]?.threads[0]?.serviceName).toBe("checkout-api");
		expect(feed.units[1]?.threads[0]?.projectName).toBe("acme/shop");
	});

	it("a row says what its thread waits on, new and legacy asks alike, and whether it keeps a draft (#1024)", async () => {
		const waiting = run({
			status: "running",
			awaitingApprovalAt: new Date("2026-11-10T11:30:00Z"),
		});
		const quiet = run({});
		feedRows = [waiting, quiet];
		const base = { runId: waiting.id, branchId: "run", path: [], label: null, ts: "2026-11-10T11:30:00.000Z" };
		const askId = "3f0c9a52-6f42-4c55-9c1a-1d6bb0f4f2a1";
		prisma.investigationEvent.findMany.mockResolvedValue([
			{
				investigationId: waiting.id,
				event: JSON.stringify({ ...base, kind: "permission_ask", seq: 1, askId: "8c8b1c0e-0d55-4f27-9f0a-3e7d1d1b6b11", title: "Run kubectl", detail: null, toolKind: "execute", expiresAt: base.ts }),
			},
			{
				investigationId: waiting.id,
				event: JSON.stringify({ ...base, kind: "permission_answer", seq: 2, askId: "8c8b1c0e-0d55-4f27-9f0a-3e7d1d1b6b11", outcome: "approved" }),
			},
			{
				investigationId: waiting.id,
				event: JSON.stringify({
					...base,
					kind: "ask_opened",
					seq: 3,
					ask: { askId, threadId: waiting.id, kind: "question", requiresHost: false, source: { kind: "agent" }, title: "Which environment?", openedAt: base.ts },
				}),
			},
		]);
		const drafts = new Set([`thread:${quiet.id}`]);
		const svc = new ThreadsService(
			prisma as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ withDrafts: async () => drafts } as never,
			{} as never,
			{ rowGlyphs: async () => new Map() } as never,
			lifecycle as never,
		);
		const feed = await svc.feed(query(), NOW);
		const rows = feed.units.flatMap((u) => u.threads);
		const byId = new Map(rows.map((r) => [r.id, r]));
		expect(byId.get(waiting.id)?.waitingAsk).toEqual({ kind: "question", title: "Which environment?" });
		expect(byId.get(waiting.id)?.hasDraft).toBe(false);
		expect(byId.get(quiet.id)?.waitingAsk).toBeNull();
		expect(byId.get(quiet.id)?.hasDraft).toBe(true);
	});

	it("pages an incident's threads as one unit", async () => {
		const inc = incident();
		const a = run({ incidentId: inc.id, incident: inc, kind: "investigation" });
		const b = run({ incidentId: inc.id, incident: inc });
		const c = run({ createdAt: new Date("2026-11-10T10:00:00Z") });
		feedRows = [a, c, b];
		const first = await service().feed(query({ limit: 1 }), NOW);
		expect(first.units).toHaveLength(1);
		expect(first.units[0]?.threads.map((t) => t.id).sort()).toEqual(
			[a.id, b.id].sort(),
		);
		expect(first.nextCursor).toBe(1);
		const second = await service().feed(query({ limit: 1, cursor: 1 }), NOW);
		expect(second.units[0]?.threads.map((t) => t.id)).toEqual([c.id]);
		expect(second.nextCursor).toBeNull();
	});

	it("counts the last event as activity, so a settled thread wakes", async () => {
		const t = run({
			settledAt: new Date("2026-11-10T11:10:00Z"),
			lastVisitedAt: new Date("2026-11-10T11:58:00Z"),
		});
		feedRows = [t];
		expect((await service().feed(query(), NOW)).units[0]?.section).toBe(
			"settled",
		);
		prisma.investigationEvent.groupBy.mockResolvedValue([
			{
				investigationId: t.id,
				_max: { createdAt: new Date("2026-11-10T11:20:00Z") },
			},
		]);
		expect((await service().feed(query(), NOW)).units[0]?.section).toBe(
			"active",
		);
	});

	it("filters by section and time, and searches titles, names and INC numbers", async () => {
		const quiet = run({ createdAt: new Date("2026-11-01T00:00:00Z") });
		const fresh = run();
		feedRows = [fresh, quiet];
		const settled = await service().feed(query({ section: "settled" }), NOW);
		expect(settled.units.map((u) => u.threads[0]?.id)).toEqual([quiet.id]);
		expect(settled.counts.active).toBe(1);
		const recent = await service().feed(
			query({ since: "2026-11-09T00:00:00Z" }),
			NOW,
		);
		expect(recent.units.map((u) => u.threads[0]?.id)).toEqual([fresh.id]);

		await service().feed(query({ search: "INC-7", kind: "investigation" }), NOW);
		const where = prisma.investigation.findMany.mock.calls
			.map((c) => c[0]?.where)
			.find((w) => w?.kind === "investigation");
		expect(where.kind).toBe("investigation");
		expect(where.OR).toContainEqual({ title: { contains: "INC-7" } });
		expect(where.OR).toContainEqual({
			incident: {
				is: {
					OR: [{ title: { contains: "INC-7" } }, { number: 7 }],
				},
			},
		});
	});

	it("reads the quiet days from settings, defaulting to 7", async () => {
		expect(await service().getSettings()).toEqual({ settleAfterDays: 7 });
		prisma.setting.findUnique.mockResolvedValue({
			value: JSON.stringify({ settleAfterDays: 30 }),
		});
		const quiet = run({ createdAt: new Date("2026-11-01T00:00:00Z") });
		feedRows = [quiet];
		expect((await service().feed(query(), NOW)).units[0]?.section).toBe(
			"active",
		);
		prisma.setting.findUnique.mockResolvedValue({ value: "not json" });
		expect(await service().getSettings()).toEqual({ settleAfterDays: 7 });
		const note = vi.spyOn(liveChanges, "noteTopic");
		await service().updateSettings({ settleAfterDays: 5 });
		expect(prisma.setting.upsert).toHaveBeenCalledWith(
			expect.objectContaining({ where: { key: "threads.list" } }),
		);
		// Other browsers' thread lists re-read the new quiet days.
		expect(note).toHaveBeenCalledWith("threads");
		note.mockRestore();
	});

	it("saving the quiet days alone keeps where new threads work, and each save reads back", async () => {
		let stored: string | null = null;
		prisma.setting.findUnique.mockImplementation(async () =>
			stored === null ? null : { value: stored },
		);
		prisma.setting.upsert.mockImplementation(
			async (args: {
				create: { value: string };
				update: { value: string };
			}) => {
				stored = stored === null ? args.create.value : args.update.value;
				return {};
			},
		);
		await service().updateSettings({
			settleAfterDays: 3,
			newThreadsWorkIn: "checkout",
		});
		const kept = await service().updateSettings({ settleAfterDays: 5 });
		expect(kept).toEqual({ settleAfterDays: 5, newThreadsWorkIn: "checkout" });
		expect(JSON.parse(stored ?? "null")).toEqual({
			settleAfterDays: 5,
			newThreadsWorkIn: "checkout",
		});
		expect(await service().getSettings()).toEqual({
			settleAfterDays: 5,
			newThreadsWorkIn: "checkout",
		});
		const changed = await service().updateSettings({
			settleAfterDays: 5,
			newThreadsWorkIn: "worktree",
		});
		expect(changed).toEqual({
			settleAfterDays: 5,
			newThreadsWorkIn: "worktree",
		});
		expect(await service().getSettings()).toEqual({
			settleAfterDays: 5,
			newThreadsWorkIn: "worktree",
		});
	});

	it("marks one thread seen, and refuses an unknown one", async () => {
		const id = uuid();
		const stamp = new Date("2026-01-01T00:00:00Z");
		prisma.investigation.findUnique.mockResolvedValue({ updatedAt: stamp });
		await service().visit(id);
		// Seen state keeps the row's updatedAt, which orders the feed.
		expect(prisma.investigation.updateMany).toHaveBeenCalledWith({
			where: { id, updatedAt: stamp },
			data: { lastVisitedAt: expect.any(Date), updatedAt: stamp },
		});
		prisma.investigation.findUnique.mockResolvedValue(null);
		await expect(service().visit(id)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("reports a conflict, not success, when every read-state write loses its race", async () => {
		const id = uuid();
		prisma.investigation.findUnique.mockResolvedValue({
			incidentId: null,
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		});
		prisma.investigation.findMany.mockResolvedValue([{ id, settledAt: null, lastActivityAt: null, updatedAt: new Date(), teardownAt: null }]);
		prisma.investigation.updateMany.mockResolvedValue({ count: 0 });
		await expect(service().visit(id)).rejects.toMatchObject({ code: "CONFLICT" });
		expect(prisma.investigation.updateMany).toHaveBeenCalledTimes(3);
		await expect(service().settle(id, true)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		// A settle that did not happen leaves what the agent scheduled in place.
		expect(prisma.threadWake.updateMany).not.toHaveBeenCalled();
		expect(prisma.prWatch.deleteMany).not.toHaveBeenCalled();
	});

	it("settles an incident's whole block, and undoes it", async () => {
		const ids = [uuid(), uuid()];
		const stamp = new Date("2026-01-01T00:00:00Z");
		lifecycle.block.mockResolvedValue(ids);
		prisma.investigation.findUnique.mockImplementation(
			async ({ where }: { where: { id: string } }) => ({
				id: where.id,
				updatedAt: stamp,
				settledAt: null,
			}),
		);
		prisma.investigation.findMany.mockResolvedValue(
			ids.map((id) => ({
				id,
				settledAt: null,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: null,
			})),
		);
		expect(await service().settle(ids[0] as string, true)).toMatchObject({ ids });
		expect(prisma.investigation.findMany).toHaveBeenCalledWith({
			where: { id: { in: ids } },
			select: {
				id: true,
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
				teardownAt: true,
			},
		});
		for (const id of ids)
			expect(prisma.investigation.updateMany).toHaveBeenCalledWith({
				where: { id, updatedAt: stamp },
				data: { settledAt: expect.any(Date), updatedAt: stamp },
			});
		// A bare Undo clears only the thread it names, never its siblings (#1020).
		prisma.investigation.updateMany.mockClear();
		await service().settle(ids[0] as string, false);
		expect(prisma.investigation.updateMany).toHaveBeenCalledWith({
			where: { id: ids[0], updatedAt: stamp },
			data: { settledAt: null, updatedAt: stamp },
		});
		expect(prisma.investigation.updateMany).toHaveBeenCalledWith({
			where: { id: ids[0] },
			data: { teardownAt: null, updatedAt: stamp },
		});
		lifecycle.block.mockResolvedValue([]);
		await expect(service().settle(uuid(), true)).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("Undo puts each thread of an incident block back as it was, an earlier Settle included", async () => {
		const inc = uuid();
		const earlier = new Date("2020-01-01T08:00:00Z");
		const stamp = new Date("2026-01-01T00:00:00Z");
		const rows = [
			{ id: uuid(), incidentId: inc, settledAt: earlier, teardownAt: null as Date | null },
			{ id: uuid(), incidentId: inc, settledAt: null as Date | null, teardownAt: null as Date | null },
		];
		lifecycle.block.mockResolvedValue(rows.map((r) => r.id));
		lifecycle.descendants.mockResolvedValue([]);
		prisma.investigation.findUnique.mockImplementation(
			async ({ where }: { where: { id: string } }) => {
				const r = rows.find((x) => x.id === where.id);
				return r ? { id: r.id, updatedAt: stamp, settledAt: r.settledAt } : null;
			},
		);
		prisma.investigation.findMany.mockImplementation(async () =>
			rows.map((r) => ({
				id: r.id,
				settledAt: r.settledAt,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: r.teardownAt,
			})),
		);
		prisma.investigation.updateMany.mockImplementation(
			async ({ where, data }: { where: { id: string | { in: string[] } }; data: { settledAt?: Date | null; teardownAt?: Date | null } }) => {
				if (typeof where.id === "string") {
					const r = rows.find((x) => x.id === where.id);
					if (r && "settledAt" in data) r.settledAt = data.settledAt ?? null;
					if (r && "teardownAt" in data) r.teardownAt = data.teardownAt ?? null;
					return { count: 1 };
				}
				const ids = where.id?.in ?? [];
				for (const r of rows) {
					if (ids.includes(r.id)) {
						if ("settledAt" in data) r.settledAt = data.settledAt ?? null;
						if ("teardownAt" in data) r.teardownAt = data.teardownAt ?? null;
					}
				}
				return { count: ids.length };
			},
		);

		const done = await service().settle(rows[1]?.id as string, true);
		expect(rows.every((r) => r.settledAt && r.settledAt > earlier)).toBe(true);
		expect(done.previous).toEqual([
			{ id: rows[0]?.id, settledAt: earlier.toISOString() },
			{ id: rows[1]?.id, settledAt: null },
		]);

		await service().settle(rows[1]?.id as string, false, done.previous);
		expect(rows.map((r) => r.settledAt)).toEqual([earlier, null]);
	});

	it("puts the written threads back when a later one in the block conflicts", async () => {
		const earlier = new Date("2020-01-01T08:00:00Z");
		const rows = [
			{ id: uuid(), settledAt: earlier as Date | null },
			{ id: uuid(), settledAt: null as Date | null },
		];
		const stamp = new Date("2026-01-01T00:00:00Z");
		lifecycle.block.mockResolvedValue(rows.map((r) => r.id));
		prisma.investigation.findUnique.mockImplementation(
			async ({ where }: { where: { id: string } }) => {
				const r = rows.find((x) => x.id === where.id);
				return r ? { id: r.id, updatedAt: stamp, settledAt: r.settledAt } : null;
			},
		);
		prisma.investigation.findMany.mockImplementation(async () =>
			rows.map((r) => ({
				id: r.id,
				settledAt: r.settledAt,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: null,
			})),
		);
		prisma.investigation.updateMany.mockImplementation(
			async ({ where, data }: { where: { id: string }; data: { settledAt?: Date | null; teardownAt?: Date | null } }) => {
				const r = rows.find((x) => x.id === where.id);
				if (!r || where.id === rows[1]?.id) return { count: 0 };
				if ("settledAt" in data) r.settledAt = data.settledAt ?? null;
				return { count: 1 };
			},
		);
		await expect(service().settle(rows[0]?.id as string, true)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(rows.map((r) => r.settledAt)).toEqual([earlier, null]);
	});

	it("says the block is partly settled when a restore write also conflicts", async () => {
		const rows = [
			{ id: uuid(), settledAt: null as Date | null },
			{ id: uuid(), settledAt: null as Date | null },
		];
		const stamp = new Date("2026-01-01T00:00:00Z");
		lifecycle.block.mockResolvedValue(rows.map((r) => r.id));
		prisma.investigation.findUnique.mockImplementation(
			async ({ where }: { where: { id: string } }) => {
				const r = rows.find((x) => x.id === where.id);
				return r ? { id: r.id, updatedAt: stamp, settledAt: r.settledAt } : null;
			},
		);
		prisma.investigation.findMany.mockImplementation(async () =>
			rows.map((r) => ({
				id: r.id,
				settledAt: r.settledAt,
				lastActivityAt: null,
				updatedAt: stamp,
				teardownAt: null,
			})),
		);
		let firstWrites = 0;
		prisma.investigation.updateMany.mockImplementation(
			async ({ where, data }: { where: { id: string }; data: { settledAt?: Date | null; teardownAt?: Date | null } }) => {
				if (where.id !== rows[0]?.id || firstWrites++ > 0) return { count: 0 };
				if ("settledAt" in data) (rows[0] as { settledAt: Date | null }).settledAt = data.settledAt ?? null;
				return { count: 1 };
			},
		);
		await expect(service().settle(rows[0]?.id as string, true)).rejects.toMatchObject({
			code: "CONFLICT",
			message: expect.stringContaining("could not be put back"),
		});
		expect(rows[0]?.settledAt).not.toBeNull();
	});

	it("restores only threads of the block it was asked about", async () => {
		const own = uuid();
		lifecycle.block.mockResolvedValue([own]);
		lifecycle.descendants.mockResolvedValue([]);
		const ownRow = { id: own, settledAt: null, lastActivityAt: null, updatedAt: new Date(), teardownAt: null };
		prisma.investigation.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
			where.id.in.includes(own) ? [ownRow] : [],
		);
		await service().settle(own, false, [
			{ id: uuid(), settledAt: "2026-11-01T00:00:00.000Z" },
		]);
		const settledWrites = prisma.investigation.updateMany.mock.calls
			.map((c) => c[0])
			.filter((c) => "settledAt" in ((c as { data?: object }).data ?? {}));
		expect(settledWrites).toEqual([]);
		const teardownWrites = prisma.investigation.updateMany.mock.calls
			.map((c) => c[0])
			.filter((c) => "teardownAt" in ((c as { data?: object }).data ?? {}));
		expect(teardownWrites).toEqual([]);
	});

	it("an undo clears the teardown of a thread that was open before, never of one settled earlier", async () => {
		const earlier = uuid();
		const open = uuid();
		const stamp = new Date("2026-11-10T11:00:00Z");
		lifecycle.block.mockResolvedValue([open, earlier]);
		lifecycle.descendants.mockResolvedValue([]);
		const rowOf = (id: string, settledAt: Date | null) => ({
			id,
			settledAt,
			lastActivityAt: null,
			updatedAt: stamp,
			teardownAt: null,
		});
		prisma.investigation.findMany.mockImplementation(async () => [
			rowOf(open, null),
			rowOf(earlier, new Date("2026-11-01T00:00:00.000Z")),
		]);
		prisma.investigation.updateMany.mockResolvedValue({ count: 1 });
		await service().settle(open, false, [
			{ id: open, settledAt: null },
			{ id: earlier, settledAt: "2026-11-01T00:00:00.000Z" },
		]);
		const cleared = prisma.investigation.updateMany.mock.calls
			.map((c) => c[0] as { where: { id: string }; data: { teardownAt?: Date | null } })
			.filter((c) => "teardownAt" in c.data)
			.map((c) => [c.where.id, c.data.teardownAt]);
		expect(cleared).toEqual([[open, null]]);
	});

	it("shows the agent's latest sentence as the row's third line", async () => {
		const t = run({ status: "running" });
		feedRows = [t];
		prisma.investigationEvent.findFirst.mockResolvedValue({
			investigationId: t.id,
			event: JSON.stringify({ kind: "agent_step", text: "Reading retry.ts" }),
		});
		const feed = await service().feed(query(), NOW);
		expect(feed.units[0]?.threads[0]?.latestText).toBe("Reading retry.ts");
	});

	it("a live row carries its branch's commit count, a settled one none, and an incident unit its alert count", async () => {
		const workspace = JSON.stringify({ layout: "single", cwd: "/work/fix", repos: [] });
		const inc = incident({ alertCount: 4 });
		const live = run({ status: "running", workspace, incidentId: inc.id, incident: inc });
		const settled = run({ workspace, settledAt: new Date("2026-11-10T11:30:00Z") });
		feedRows = [live, settled];
		commits.calls = [];
		const feed = await service().feed(query(), NOW);
		const rows = feed.units.flatMap((u) => u.threads);
		expect(rows.find((t) => t.id === live.id)?.commits).toBe(3);
		expect(rows.find((t) => t.id === settled.id)?.commits).toBeNull();
		expect(commits.calls).toHaveLength(1);
		expect(feed.units.find((u) => u.incident)?.incident?.alertCount).toBe(4);
	});

	it("a quiet thread with no incident sits in settled, unless auto-settle is never, it still owes work, or it was settled by hand", async () => {
		const ago = new Date("2026-11-01T00:00:00Z");
		const quiet = run({ createdAt: ago });
		const never = run({ createdAt: ago, autoSettle: "never" });
		const wake = run({ createdAt: ago, wakes: [{ state: "pending" }] });
		const cronNext = run({
			createdAt: ago,
			cronJobs: [{ nextAt: new Date("2026-12-01T00:00:00Z"), pendingSince: null }],
		});
		const cronWaiting = run({
			createdAt: ago,
			cronJobs: [{ nextAt: null, pendingSince: new Date("2026-11-02T00:00:00Z") }],
		});
		const retired = run({ createdAt: ago, cronJobs: [{ nextAt: null, pendingSince: null }] });
		const subscription = run({ createdAt: ago, prSubscriptions: [{ state: "active" }] });
		const disconnected = run({ createdAt: ago, prSubscriptions: [{ state: "disconnected" }] });
		const endedSub = run({ createdAt: ago, prSubscriptions: [{ state: "ended" }] });
		const ask = run({ createdAt: ago, pendingActions: [{ state: "executing" }] });
		const closedAsk = run({ createdAt: ago, pendingActions: [{ state: "cancelled" }] });
		const settledByHand = run({
			createdAt: ago,
			autoSettle: "never",
			settledAt: new Date("2026-11-09T00:00:00Z"),
			lastVisitedAt: new Date("2026-11-09T00:00:00Z"),
		});
		feedRows = [
			quiet,
			never,
			wake,
			cronNext,
			cronWaiting,
			retired,
			subscription,
			disconnected,
			endedSub,
			ask,
			closedAsk,
			settledByHand,
		];
		const feed = await service().feed(query(), NOW);
		const sectionOf = (id: string) =>
			feed.units.find((u) => u.threads.some((t) => t.id === id))?.section;
		const rowOf = (id: string) => feed.units.flatMap((u) => u.threads).find((t) => t.id === id);
		expect([
			sectionOf(quiet.id),
			rowOf(quiet.id)?.autoSettle,
			sectionOf(never.id),
			rowOf(never.id)?.autoSettle,
			sectionOf(wake.id),
			sectionOf(cronNext.id),
			sectionOf(cronWaiting.id),
			sectionOf(retired.id),
			sectionOf(subscription.id),
			sectionOf(disconnected.id),
			sectionOf(endedSub.id),
			sectionOf(ask.id),
			sectionOf(closedAsk.id),
			sectionOf(settledByHand.id),
			rowOf(settledByHand.id)?.autoSettle,
		]).toEqual([
			"settled",
			"default",
			"active",
			"never",
			"active",
			"active",
			"active",
			"settled",
			"active",
			"active",
			"settled",
			"active",
			"settled",
			"settled",
			"never",
		]);
	});

	it("merges cron limits per key, so sending only jobs keeps the stored gap", async () => {
		let stored: string | null = null;
		prisma.setting.findUnique.mockImplementation(async () =>
			stored === null ? null : { value: stored },
		);
		prisma.setting.upsert.mockImplementation(
			async (args: { create: { value: string }; update: { value: string } }) => {
				stored = stored === null ? args.create.value : args.update.value;
				return {};
			},
		);
		await service().updateSettings({
			settleAfterDays: 7,
			cron: { minGapMinutes: 12, expiresDays: 9 },
		});
		const kept = await service().updateSettings({ settleAfterDays: 7, cron: { jobs: 20 } });
		expect(kept).toEqual({
			settleAfterDays: 7,
			cron: { minGapMinutes: 12, expiresDays: 9, jobs: 20 },
		});
		expect(await service().getSettings()).toEqual(kept);
		const over = ThreadSettingsSchema.safeParse({ settleAfterDays: 7, cron: { jobs: 201 } });
		expect(over.success).toBe(false);
		const under = ThreadSettingsSchema.safeParse({ settleAfterDays: 7, cron: { jobs: 0 } });
		expect(under.success).toBe(false);
		const gap = ThreadSettingsSchema.safeParse({ settleAfterDays: 7, cron: { minGapMinutes: 1441 } });
		expect(gap.success).toBe(false);
		const expiry = ThreadSettingsSchema.safeParse({ settleAfterDays: 7, cron: { expiresDays: 366 } });
		expect(expiry.success).toBe(false);
		expect(
			ThreadSettingsSchema.safeParse({
				settleAfterDays: 7,
				cron: { jobs: 200, minGapMinutes: 1440, expiresDays: 365 },
			}).success,
		).toBe(true);
	});
});
