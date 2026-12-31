// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { Logger } from "../../host/logger/index.js";
import { Prisma } from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { ThreadRunsService } from "./thread-runs.service.js";
import type { SettingsService } from "../../host/settings/settings.service.js";

const INV_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

function stepEvent(seq: number, branchId = "branch-1"): CanonicalEvent {
	return {
		kind: "agent_step",
		runId: RUN_ID,
		branchId,
		path: [],
		seq,
		ts: "2026-07-05T00:00:00.000Z",
		text: "thinking",
		toolCalls: [],
	};
}

function p2002(): Prisma.PrismaClientKnownRequestError {
	return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
		code: "P2002",
		clientVersion: "7.8.0",
	});
}

function makeMockPrisma() {
	return {
		threadEvent: {
			create: vi.fn().mockResolvedValue({}),
			findMany: vi.fn().mockResolvedValue([]),
		},
		thread: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
	};
}

function buildService(mockPrisma: ReturnType<typeof makeMockPrisma>) {
	return new ThreadRunsService(
		mockPrisma as unknown as PrismaService,
		{ isResetting: () => false } as unknown as SettingsService,
	);
}

describe("ThreadRunsService — durable event record", () => {
	let mockPrisma: ReturnType<typeof makeMockPrisma>;
	let service: ThreadRunsService;

	beforeEach(async () => {
		vi.clearAllMocks();
		vi.spyOn(Logger.prototype, "info").mockImplementation(() => {});
		vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
		mockPrisma = makeMockPrisma();
		service = buildService(mockPrisma);
	});

	describe("appendEvents (idempotent bulk insert)", () => {
		it("stamps the thread's last activity once something was stored, and not for duplicates alone (#1024)", async () => {
			await service.appendEvents(INV_ID, [stepEvent(1)]);
			expect(mockPrisma.thread.updateMany).toHaveBeenCalledWith({
				where: { id: INV_ID },
				data: { lastActivityAt: expect.any(Date) },
			});
			mockPrisma.thread.updateMany.mockClear();
			mockPrisma.threadEvent.create.mockRejectedValue(p2002());
			await service.appendEvents(INV_ID, [stepEvent(1)]);
			expect(mockPrisma.thread.updateMany).not.toHaveBeenCalled();
		});

		it("hands readers only the newly stored events, and a reader's failure only logs (#1024)", async () => {
			const seen: number[][] = [];
			service.onEventsAppended(async (_id, events) => {
				seen.push(events.map((e) => e.seq));
			});
			service.onEventsAppended(async () => {
				throw new Error("reader broke");
			});
			mockPrisma.threadEvent.create
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce(p2002());
			const result = await service.appendEvents(INV_ID, [stepEvent(1), stepEvent(2)]);
			expect(result).toEqual({ inserted: 1, duplicates: 1 });
			expect(seen).toEqual([[1]]);
			mockPrisma.threadEvent.create.mockRejectedValueOnce(p2002());
			await service.appendEvents(INV_ID, [stepEvent(2)]);
			expect(seen).toEqual([[1]]);
		});

		it("still stamps activity and reaches readers when the projection write fails after the insert (#1176)", async () => {
			const seen: number[][] = [];
			service.onEventsAppended(async (_id, events) => {
				seen.push(events.map((e) => e.seq));
			});
			Object.assign(mockPrisma, {
				subagentSession: {
					upsert: vi.fn().mockRejectedValueOnce(new Error("disk full")),
				},
			});
			const sub = {
				kind: "subagent",
				phase: "started",
				runId: RUN_ID,
				branchId: "branch-1",
				path: [],
				seq: 1,
				ts: "2026-07-05T00:00:00.000Z",
				sessionId: "sub-1",
				state: "running",
			} as CanonicalEvent;

			await expect(service.appendEvents(INV_ID, [sub])).rejects.toThrow(
				"disk full",
			);
			expect(seen).toEqual([[1]]);
			expect(mockPrisma.thread.updateMany).toHaveBeenCalledTimes(1);

			mockPrisma.threadEvent.create.mockRejectedValueOnce(p2002());
			await service.appendEvents(INV_ID, [sub]);
			expect(seen).toEqual([[1]]);
		});

		it("names each event whose row is there, new or already stored, when a later one fails", async () => {
			mockPrisma.threadEvent.create
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce(p2002())
				.mockRejectedValueOnce(new Error("disk full"));
			const events = [stepEvent(1), stepEvent(2), stepEvent(3)];
			const there: CanonicalEvent[] = [];
			await expect(service.appendEvents(INV_ID, events, (e) => there.push(e))).rejects.toThrow("disk full");
			expect(there).toEqual(events.slice(0, 2));
		});

		it("inserts one row per event, JSON-encoding the full canonical event", async () => {
			const result = await service.appendEvents(INV_ID, [
				stepEvent(1),
				stepEvent(2),
			]);

			expect(result).toEqual({ inserted: 2, duplicates: 0 });
			expect(mockPrisma.threadEvent.create).toHaveBeenCalledTimes(2);
			const firstArg = mockPrisma.threadEvent.create.mock.calls[0][0];
			expect(firstArg.data).toMatchObject({
				threadId: INV_ID,
				seq: 1,
				branchId: "branch-1",
			});
			expect(JSON.parse(firstArg.data.event)).toMatchObject({
				kind: "agent_step",
				seq: 1,
			});
		});

		it("swallows a duplicate (P2002) as a no-op — a batch retry is idempotent", async () => {
			mockPrisma.threadEvent.create
				.mockResolvedValueOnce({})
				.mockRejectedValueOnce(p2002());

			const result = await service.appendEvents(INV_ID, [
				stepEvent(1),
				stepEvent(2),
			]);

			expect(result).toEqual({ inserted: 1, duplicates: 1 });
		});

		it("records a stored event's session row again on a duplicate retry (#1176)", async () => {
			const upsert = vi.fn().mockResolvedValue({});
			Object.assign(mockPrisma, { subagentSession: { upsert } });
			mockPrisma.threadEvent.create.mockRejectedValue(p2002());

			await service.appendEvents(INV_ID, [
				{
					kind: "subagent",
					phase: "started",
					runId: RUN_ID,
					branchId: "branch-1",
					path: [],
					seq: 1,
					ts: "2026-07-05T00:00:00.000Z",
					sessionId: "sub-1",
					state: "running",
				} as CanonicalEvent,
			]);

			expect(upsert).toHaveBeenCalledTimes(1);
		});

		it("re-appending the exact same batch is a full no-op (all duplicates)", async () => {
			mockPrisma.threadEvent.create.mockRejectedValue(p2002());

			const result = await service.appendEvents(INV_ID, [
				stepEvent(1),
				stepEvent(2),
			]);

			expect(result).toEqual({ inserted: 0, duplicates: 2 });
		});

		it("rethrows a non-duplicate DB error (it is not swallowed as a dupe)", async () => {
			mockPrisma.threadEvent.create.mockRejectedValueOnce(
				new Prisma.PrismaClientKnownRequestError("FK violation", {
					code: "P2003",
					clientVersion: "7.8.0",
				}),
			);

			await expect(
				service.appendEvents(INV_ID, [stepEvent(1)]),
			).rejects.toThrow();
		});
	});

	describe("getEvents (seq-cursor replay)", () => {
		it("parses stored blobs back through the schema and returns a null nextCursor under a full page", async () => {
			mockPrisma.threadEvent.findMany.mockResolvedValueOnce([
				{
					id: "r1",
					seq: 1,
					branchId: "branch-1",
					event: JSON.stringify(stepEvent(1)),
				},
				{
					id: "r2",
					seq: 2,
					branchId: "branch-1",
					event: JSON.stringify(stepEvent(2)),
				},
			]);

			const page = await service.getEvents(INV_ID, undefined, 100);

			expect(page.events).toHaveLength(2);
			expect(page.events[0]).toMatchObject({ kind: "agent_step", seq: 1 });
			expect(page.nextCursor).toBeNull();
			// First page: no cursor filter applied.
			expect(
				mockPrisma.threadEvent.findMany.mock.calls[0][0].where,
			).toEqual({ foldedBy: null, threadId: INV_ID });
		});

		it("applies the exclusive seq cursor and reports nextCursor when more rows exist", async () => {
			// take = limit + 1: the overflow row (seq 3) proves there is a next page.
			mockPrisma.threadEvent.findMany.mockResolvedValueOnce([
				{
					id: "r2",
					seq: 2,
					branchId: "branch-1",
					event: JSON.stringify(stepEvent(2)),
				},
				{
					id: "r3",
					seq: 3,
					branchId: "branch-1",
					event: JSON.stringify(stepEvent(3)),
				},
			]);

			const page = await service.getEvents(INV_ID, 1, 1);

			expect(page.events).toHaveLength(1);
			expect(page.events[0]).toMatchObject({ seq: 2 });
			expect(page.nextCursor).toBe(2);
			const query = mockPrisma.threadEvent.findMany.mock.calls[0][0];
			expect(query.where).toEqual({ foldedBy: null, threadId: INV_ID, seq: { gt: 1 } });
			expect(query.take).toBe(2);
		});

		it("never splits a same-seq fan-out group across a page boundary", async () => {
			// limit 3, branches b1..b3: page would end mid-group at seq 2 — the whole
			// seq-2 group is held back and re-read by the next page's cursor.
			mockPrisma.threadEvent.findMany.mockResolvedValueOnce([
				{
					id: "r1",
					seq: 1,
					branchId: "b1",
					event: JSON.stringify(stepEvent(1, "b1")),
				},
				{
					id: "r2",
					seq: 1,
					branchId: "b2",
					event: JSON.stringify(stepEvent(1, "b2")),
				},
				{
					id: "r3",
					seq: 2,
					branchId: "b1",
					event: JSON.stringify(stepEvent(2, "b1")),
				},
				{
					id: "r4",
					seq: 2,
					branchId: "b2",
					event: JSON.stringify(stepEvent(2, "b2")),
				},
			]);

			const page = await service.getEvents(INV_ID, undefined, 3);

			expect(page.events).toHaveLength(2);
			expect(page.events.every((e) => e.seq === 1)).toBe(true);
			expect(page.nextCursor).toBe(1);
		});

		it("returns a seq group wider than the limit whole instead of looping", async () => {
			const group = ["b1", "b2", "b3"].map((b, i) => ({
				id: `r${i}`,
				seq: 5,
				branchId: b,
				event: JSON.stringify(stepEvent(5, b)),
			}));
			// First fetch (take limit+1 = 2): both rows share seq 5 → trimming would
			// empty the page, so the service refetches the entire group.
			mockPrisma.threadEvent.findMany
				.mockResolvedValueOnce(group.slice(0, 2))
				.mockResolvedValueOnce(group);

			const page = await service.getEvents(INV_ID, 4, 1);

			expect(page.events).toHaveLength(3);
			expect(page.nextCursor).toBe(5);
			expect(
				mockPrisma.threadEvent.findMany.mock.calls[1][0].where,
			).toEqual({ foldedBy: null, threadId: INV_ID, seq: 5 });
		});

		it("drops a corrupt row rather than surfacing it", async () => {
			mockPrisma.threadEvent.findMany.mockResolvedValueOnce([
				{ id: "r1", seq: 1, branchId: "branch-1", event: "not json{" },
				{
					id: "r2",
					seq: 2,
					branchId: "branch-1",
					event: JSON.stringify(stepEvent(2)),
				},
			]);

			const page = await service.getEvents(INV_ID, undefined, 100);

			expect(page.events).toHaveLength(1);
			expect(page.events[0]).toMatchObject({ seq: 2 });
		});
	});
});
