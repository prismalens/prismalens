// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../transport/live/live-changes.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import { AttentionService } from "./attention.service.js";
import { startService, stopService } from "../../../test/support/running.js";

describe("AttentionService.markThreadRead (#1181)", () => {
	let service: AttentionService;
	let prismaMock: {
		thread: {
			findUnique: ReturnType<typeof vi.fn>;
			updateMany: ReturnType<typeof vi.fn>;
		};
		threadEvent: { findFirst: ReturnType<typeof vi.fn> };
		threadRead: {
			findUnique: ReturnType<typeof vi.fn>;
			upsert: ReturnType<typeof vi.fn>;
		};
		attentionEvent: { updateMany: ReturnType<typeof vi.fn> };
	};

	beforeEach(() => {
		vi.clearAllMocks();
		prismaMock = {
			thread: {
				findUnique: vi.fn().mockResolvedValue({
					eventGeneration: 1,
					eventOrdinal: 10,
					updatedAt: new Date("2026-11-12T10:00:00Z"),
				}),
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
			threadEvent: {
				findFirst: vi.fn().mockResolvedValue({ ordinal: 5 }),
			},
			threadRead: {
				findUnique: vi.fn().mockResolvedValue(null),
				upsert: vi.fn().mockResolvedValue({}),
			},
			attentionEvent: {
				updateMany: vi.fn().mockResolvedValue({ count: 0 }),
			},
		};
		service = new AttentionService(
			prismaMock as unknown as PrismaService,
			{} as never,
			{} as never,
		);
	});

	it("an advance does not call liveChanges.noteTopic('threads')", async () => {
		const noteSpy = vi.spyOn(liveChanges, "noteTopic");
		const advanced = await service.markThreadRead("inv-1", "main:5");

		expect(advanced).toBe(true);
		expect(noteSpy).not.toHaveBeenCalledWith("threads");
	});

	it("calls noteTopic('attention') only when an attention event turned read", async () => {
		const noteSpy = vi.spyOn(liveChanges, "noteTopic");

		prismaMock.attentionEvent.updateMany.mockResolvedValueOnce({ count: 0 });
		const advancedNoEvents = await service.markThreadRead("inv-1", "main:5");
		expect(advancedNoEvents).toBe(true);
		expect(noteSpy).not.toHaveBeenCalledWith("attention");

		prismaMock.attentionEvent.updateMany.mockResolvedValueOnce({ count: 2 });
		const advancedWithEvents = await service.markThreadRead("inv-1", "main:5");
		expect(advancedWithEvents).toBe(true);
		expect(noteSpy).toHaveBeenCalledWith("attention");
		expect(noteSpy).toHaveBeenCalledTimes(1);
	});
});

describe("AttentionService.scan readAt for already-read threads", () => {
	const now = new Date("2026-11-12T10:05:00Z");

	const makeRow = (
		id: string,
		eventGeneration: number,
		eventOrdinal: number,
	) => ({
		id,
		title: `Thread ${id}`,
		status: "completed",
		parentId: null,
		rootId: id,
		role: null,
		depth: 0,
		triggerType: "manual",
		scheduleId: null,
		createdAt: new Date("2026-11-12T09:00:00Z"),
		updatedAt: now,
		lastActivityAt: now,
		awaitingApprovalAt: null,
		autoPause: false,
		limitResetsAt: null,
		autoResume: true,
		eventOrdinal,
		eventGeneration,
		summary: null,
		error: null,
		endReason: null,
		completedAt: now,
		attention: { lastStatus: "working", follow: null, turnEndedAt: null },
	});

	it("sets readAt to now when ThreadRead (same generation) has ordinal >= eventOrdinal, and leaves readAt unset otherwise", async () => {
		const rows = [
			makeRow("inv-read-eq", 2, 10),
			makeRow("inv-read-ahead", 2, 10),
			makeRow("inv-behind", 2, 10),
			makeRow("inv-none", 2, 10),
			makeRow("inv-diff-gen", 2, 10),
		];

		const createMany = vi.fn().mockResolvedValue({ count: rows.length });
		const prismaMock = {
			toolAsk: { findMany: vi.fn().mockResolvedValue([]) },
			thread: { findMany: vi.fn().mockResolvedValue(rows) },
			threadAttention: { upsert: vi.fn().mockResolvedValue({}) },
			attentionEvent: {
				updateMany: vi.fn().mockResolvedValue({ count: 0 }),
				createMany,
				findMany: vi.fn().mockResolvedValue([]),
			},
			threadRead: {
				findMany: vi.fn().mockResolvedValue([
					{ threadId: "inv-read-eq", generation: 2, ordinal: 10 },
					{ threadId: "inv-read-ahead", generation: 2, ordinal: 12 },
					{ threadId: "inv-behind", generation: 2, ordinal: 9 },
					{ threadId: "inv-diff-gen", generation: 1, ordinal: 15 },
				]),
			},
			$transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
		};
		const statusesMock = {
			statuses: vi
				.fn()
				.mockResolvedValue(
					new Map(rows.map((r) => [r.id, { status: "done" as const }])),
				),
		};

		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			statusesMock as never,
			{} as never,
		);

		const recorded = await service.scan(now);
		expect(recorded).toBe(5);
		expect(createMany).toHaveBeenCalledTimes(1);

		const created = createMany.mock.calls[0]?.[0]?.data as Array<{
			threadId: string;
			readAt?: Date | null;
		}>;
		const eqEvent = created.find((e) => e.threadId === "inv-read-eq");
		const aheadEvent = created.find(
			(e) => e.threadId === "inv-read-ahead",
		);
		const behindEvent = created.find(
			(e) => e.threadId === "inv-behind",
		);
		const noneEvent = created.find((e) => e.threadId === "inv-none");
		const diffGenEvent = created.find(
			(e) => e.threadId === "inv-diff-gen",
		);

		expect(eqEvent?.readAt).toEqual(now);
		expect(aheadEvent?.readAt).toEqual(now);
		expect(behindEvent?.readAt ?? null).toBeNull();
		expect(noneEvent?.readAt ?? null).toBeNull();
		expect(diffGenEvent?.readAt ?? null).toBeNull();
	});

	it("settles unread events whose thread read landed between scan lookup and insert, leaving behind and different-generation events unread", async () => {
		const rows = [
			makeRow("inv-covered", 2, 10),
			makeRow("inv-behind", 2, 12),
			makeRow("inv-diff-gen", 3, 5),
		];
		const store: Array<{
			id: string;
			threadId: string;
			ordinal: number;
			generation: number;
			readAt: Date | null;
		}> = [];

		const prismaMock = {
			toolAsk: { findMany: vi.fn().mockResolvedValue([]) },
			thread: { findMany: vi.fn().mockResolvedValue(rows) },
			threadAttention: { upsert: vi.fn().mockResolvedValue({}) },
			attentionEvent: {
				updateMany: vi.fn(
					async (args: {
						where?: {
							id?: { in?: string[] };
							readAt?: Date | null;
						};
						data: { readAt?: Date | null };
					}) => {
						const ids = args.where?.id?.in;
						if (!ids) return { count: 0 };
						let count = 0;
						for (const row of store) {
							if (!ids.includes(row.id)) continue;
							if (
								args.where &&
								"readAt" in args.where &&
								row.readAt !== args.where.readAt
							) {
								continue;
							}
							row.readAt = args.data.readAt ?? null;
							count++;
						}
						return { count };
					},
				),
				createMany: vi.fn(
					(args: {
						data: Array<{
							threadId: string;
							ordinal: number;
							generation: number;
							readAt?: Date | null;
						}>;
					}) => {
						const p = Promise.resolve({ count: args.data.length });
						return Object.assign(p, { createData: args.data });
					},
				),
				findMany: vi.fn(
					async (args?: {
						where?: {
							readAt?: Date | null;
							threadId?: { in?: string[] };
						};
					}) => {
						const where = args?.where;
						return store
							.filter((row) => {
								if (
									where &&
									"readAt" in where &&
									row.readAt !== where.readAt
								) {
									return false;
								}
								if (
									where?.threadId?.in &&
									!where.threadId.in.includes(row.threadId)
								) {
									return false;
								}
								return true;
							})
							.map(({ id, threadId, ordinal, generation }) => ({
								id,
								threadId,
								ordinal,
								generation,
							}));
					},
				),
			},
			threadRead: {
				findMany: vi
					.fn()
					.mockResolvedValueOnce([])
					.mockResolvedValueOnce([
						{ threadId: "inv-covered", generation: 2, ordinal: 10 },
						{ threadId: "inv-behind", generation: 2, ordinal: 9 },
						{ threadId: "inv-diff-gen", generation: 2, ordinal: 99 },
					]),
			},
			$transaction: vi.fn(
				async (
					ops: Array<
						Promise<unknown> & {
							createData?: Array<{
								threadId: string;
								ordinal: number;
								generation: number;
								readAt?: Date | null;
							}>;
						}
					>,
				) => {
					const results = await Promise.all(ops);
					for (const op of ops) {
						if (!op.createData) continue;
						for (const item of op.createData) {
							store.push({
								id: `ae-${store.length + 1}`,
								threadId: item.threadId,
								ordinal: item.ordinal,
								generation: item.generation,
								readAt: item.readAt ?? null,
							});
						}
					}
					return results;
				},
			),
		};
		const statusesMock = {
			statuses: vi
				.fn()
				.mockResolvedValue(
					new Map(rows.map((r) => [r.id, { status: "done" as const }])),
				),
		};

		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			statusesMock as never,
			{} as never,
		);

		await service.scan(now);

		expect(prismaMock.threadRead.findMany).toHaveBeenCalledTimes(2);
		expect(store).toEqual([
			{
				id: "ae-1",
				threadId: "inv-covered",
				ordinal: 10,
				generation: 2,
				readAt: now,
			},
			{
				id: "ae-2",
				threadId: "inv-behind",
				ordinal: 12,
				generation: 2,
				readAt: null,
			},
			{
				id: "ae-3",
				threadId: "inv-diff-gen",
				ordinal: 5,
				generation: 3,
				readAt: null,
			},
		]);
	});

	it("closes a resolved ask even if the previous scan already recorded the final status", async () => {
		const row = {
			...makeRow("ended", 2, 10),
			attention: { lastStatus: "done", follow: null, turnEndedAt: now },
			attentionEvents: [{ id: "resolved" }],
		};
		const updateMany = vi.fn().mockResolvedValue({ count: 1 });
		const prisma = {
			toolAsk: { findMany: vi.fn().mockResolvedValue([]) },
			thread: { findMany: vi.fn().mockResolvedValue([row]) },
			threadRead: { findMany: vi.fn().mockResolvedValue([]) },
			attentionEvent: { updateMany, findMany: vi.fn().mockResolvedValue([]) },
		};
		const statuses = { statuses: async () => new Map([[row.id, {status:"done"}]]) };
		const service = new AttentionService(prisma as never, statuses as never, {} as never);
		expect(await service.scan(now)).toBe(0);
		expect(updateMany).toHaveBeenCalledWith({
			where: {id: {in: ["resolved"]}, readAt: null},
			data: {readAt: now},
		});
	});

	it("settles covered unread events even when no thread changed status in the scan", async () => {
		const rows = [
			{
				...makeRow("inv-unchanged", 2, 10),
				attentionEvents: [],
				attention: { lastStatus: "done", follow: null, turnEndedAt: now },
			},
		];

		const prismaMock = {
			toolAsk: { findMany: vi.fn().mockResolvedValue([]) },
			thread: { findMany: vi.fn().mockResolvedValue(rows) },
			threadAttention: { upsert: vi.fn().mockResolvedValue({}) },
			attentionEvent: {
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
				createMany: vi.fn().mockResolvedValue({ count: 0 }),
				findMany: vi.fn().mockResolvedValue([
					{
						id: "ae-unchanged",
						threadId: "inv-unchanged",
						ordinal: 10,
						generation: 2,
					},
				]),
			},
			threadRead: {
				findMany: vi
					.fn()
					.mockResolvedValue([
						{ threadId: "inv-unchanged", generation: 2, ordinal: 10 },
					]),
			},
			$transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
		};
		const statusesMock = {
			statuses: vi
				.fn()
				.mockResolvedValue(
					new Map(rows.map((r) => [r.id, { status: "done" as const }])),
				),
		};

		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			statusesMock as never,
			{} as never,
		);

		await service.scan(now);

		expect(prismaMock.$transaction).not.toHaveBeenCalled();
		expect(prismaMock.attentionEvent.updateMany).toHaveBeenCalledWith({
			where: { id: { in: ["ae-unchanged"] }, readAt: null },
			data: { readAt: now },
		});
	});
});

describe("AttentionService at the start", () => {
	it("settles every unread event covered by a thread read on startup", async () => {
		const now = new Date("2026-11-12T10:05:00Z");
		vi.useFakeTimers();
		vi.setSystemTime(now);
		vi.spyOn(liveChanges, "subscribe").mockImplementation(
			async function* () {},
		);

		const prismaMock = {
			attentionEvent: {
				findMany: vi.fn().mockResolvedValue([
					{
						id: "ae-covered",
						threadId: "inv-covered",
						ordinal: 10,
						generation: 2,
					},
					{
						id: "ae-behind",
						threadId: "inv-behind",
						ordinal: 12,
						generation: 2,
					},
					{
						id: "ae-diff-gen",
						threadId: "inv-diff-gen",
						ordinal: 5,
						generation: 3,
					},
				]),
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
			threadRead: {
				findMany: vi.fn().mockResolvedValue([
					{ threadId: "inv-covered", generation: 2, ordinal: 10 },
					{ threadId: "inv-behind", generation: 2, ordinal: 9 },
					{ threadId: "inv-diff-gen", generation: 2, ordinal: 99 },
				]),
			},
		};
		const windowMock = { registerPosition: vi.fn() };
		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			{} as never,
			windowMock as never,
		);

		try {
			await startService(service);
			for (let i = 0; i < 10; i++) await Promise.resolve();

			expect(windowMock.registerPosition).toHaveBeenCalledTimes(1);
			expect(prismaMock.attentionEvent.findMany).toHaveBeenCalledWith({
				where: {
					readAt: null,
					kind: { in: ["finished", "started", "failed"] },
				},
				select: {
					id: true,
					threadId: true,
					ordinal: true,
					generation: true,
				},
			});
			expect(prismaMock.attentionEvent.updateMany).toHaveBeenCalledWith({
				where: { id: { in: ["ae-covered"] }, readAt: null },
				data: { readAt: now },
			});
		} finally {
			await stopService(service);
			vi.useRealTimers();
			vi.restoreAllMocks();
		}
	});
});

it("a full delivery baseline hides earlier ids at the cutoff but keeps genuine same-time arrivals", async () => {
	const row = (id: string) => ({
		id, createdAt:new Date("2026-11-12T10:00:00Z"), threadId:"inv", kind:"failed",
		detail:null, resetsAt:null, notify:true, silenced:false,
		thread:{ attention:null, agentInstance:null, harness:null },
	});
	const full = Array.from({length:200}, (_,i) => row(String(999-i)));
	const tail = row("700");
	let page = full;
	const prisma = {
		setting: { findUnique: async () => null },
		attentionEvent: {findMany: async ({take}: {take?:number}) => take ? [...page] : [{id:tail.id}]},
	};
	const service = new AttentionService(prisma as never, {} as never, {} as never);
	const client = {id:"tab",focused:false,shell:false,viewing:null};
	expect((await service.delivery("local",client)).notice).toBeNull();
	page = [...full.slice(1),tail];
	expect((await service.delivery("local",client)).notice).toBeNull();
	page = [...page.slice(1),row("600")];
	expect((await service.delivery("local",client)).notice?.eventId).toBe("600");
});

describe("AttentionService.delivery with a concurrently deleted thread (#1541)", () => {
	it("a reset poll skips the row whose thread is gone and keeps the valid one", async () => {
		const row = (id: string, thread: unknown) => ({
			id,
			createdAt: new Date("2026-11-12T10:00:00Z"),
			threadId: `inv-${id}`,
			kind: "finished",
			detail: null,
			resetsAt: null,
			notify: true,
			silenced: false,
			thread,
		});
		const prismaMock = {
			setting: { findUnique: vi.fn().mockResolvedValue(null) },
			attentionEvent: {
				findMany: vi
					.fn()
					.mockResolvedValue([
						row("ae-deleted", null),
						row("ae-valid", {
							attention: null,
							agentInstance: null,
							harness: null,
						}),
					]),
			},
		};
		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			{} as never,
			{} as never,
		);

		const response = await service.delivery("local", {
			id: "tab",
			focused: false,
			shell: false,
			viewing: null,
			reset: true,
		});

		expect(response).toEqual({ notice: null, active: ["ae-valid"], body: "" });
	});
});

describe("AttentionService.delivery for a stopped thread", () => {
	it("a single native finished notification says the thread stopped", async () => {
		const row = {
			id: "ae-stopped",
			createdAt: new Date("2026-11-12T10:00:00Z"),
			threadId: "inv-stopped",
			kind: "finished",
			detail: null,
			resetsAt: null,
			notify: true,
			silenced: false,
			status: "stopped",
			thread: {
				attention: null,
				agentInstance: null,
				harness: null,
			},
		};
		let page: (typeof row)[] = [];
		const prismaMock = {
			setting: { findUnique: async () => null },
			attentionEvent: { findMany: async () => [...page] },
		};
		const service = new AttentionService(
			prismaMock as unknown as PrismaService,
			{} as never,
			{} as never,
		);
		const client = { id: "tab", focused: false, shell: false, viewing: null };

		// The first poll is the baseline; the event arrives after it.
		await service.delivery("local", client);
		page = [row];
		const response = await service.delivery("local", client);

		expect(response.notice).toMatchObject({
			channel: "native",
			kind: "finished",
			count: 1,
		});
		expect(response.body).toBe("A thread stopped.");
	});
});
