// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it, vi } from "vitest";
import { liveChanges } from "../../core/live/live-changes.js";
import type { PrismaService } from "../../core/prisma/prisma.service.js";
import { AttentionService } from "./attention.service.js";

describe("AttentionService.markThreadRead (#1181)", () => {
	let service: AttentionService;
	let prismaMock: {
		investigation: {
			findUnique: ReturnType<typeof vi.fn>;
			updateMany: ReturnType<typeof vi.fn>;
		};
		investigationEvent: { findFirst: ReturnType<typeof vi.fn> };
		threadRead: {
			findUnique: ReturnType<typeof vi.fn>;
			upsert: ReturnType<typeof vi.fn>;
		};
		attentionEvent: { updateMany: ReturnType<typeof vi.fn> };
	};

	beforeEach(() => {
		vi.clearAllMocks();
		prismaMock = {
			investigation: {
				findUnique: vi.fn().mockResolvedValue({
					eventGeneration: 1,
					eventOrdinal: 10,
					updatedAt: new Date("2026-11-12T10:00:00Z"),
				}),
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
			investigationEvent: {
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
		kind: "chat",
		status: "completed",
		parentId: null,
		rootId: id,
		role: null,
		depth: 0,
		triggerType: "manual",
		scheduleId: null,
		incidentId: null,
		createdAt: new Date("2026-11-12T09:00:00Z"),
		updatedAt: now,
		lastActivityAt: now,
		awaitingApprovalAt: null,
		autoPause: false,
		limitResetsAt: null,
		autoResume: true,
		eventOrdinal,
		eventGeneration,
		rootCause: null,
		report: null,
		summary: null,
		error: null,
		endReason: null,
		incident: null,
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
			investigation: { findMany: vi.fn().mockResolvedValue(rows) },
			threadAttention: { upsert: vi.fn().mockResolvedValue({}) },
			attentionEvent: {
				updateMany: vi.fn().mockResolvedValue({ count: 0 }),
				createMany,
				findMany: vi.fn().mockResolvedValue([]),
			},
			threadRead: {
				findMany: vi.fn().mockResolvedValue([
					{ investigationId: "inv-read-eq", generation: 2, ordinal: 10 },
					{ investigationId: "inv-read-ahead", generation: 2, ordinal: 12 },
					{ investigationId: "inv-behind", generation: 2, ordinal: 9 },
					{ investigationId: "inv-diff-gen", generation: 1, ordinal: 15 },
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
			investigationId: string;
			readAt?: Date | null;
		}>;
		const eqEvent = created.find((e) => e.investigationId === "inv-read-eq");
		const aheadEvent = created.find(
			(e) => e.investigationId === "inv-read-ahead",
		);
		const behindEvent = created.find(
			(e) => e.investigationId === "inv-behind",
		);
		const noneEvent = created.find((e) => e.investigationId === "inv-none");
		const diffGenEvent = created.find(
			(e) => e.investigationId === "inv-diff-gen",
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

		const prismaMock = {
			toolAsk: { findMany: vi.fn().mockResolvedValue([]) },
			investigation: { findMany: vi.fn().mockResolvedValue(rows) },
			threadAttention: { upsert: vi.fn().mockResolvedValue({}) },
			attentionEvent: {
				updateMany: vi.fn().mockResolvedValue({ count: 0 }),
				createMany: vi.fn().mockResolvedValue({ count: rows.length }),
				findMany: vi.fn().mockResolvedValue([
					{
						id: "ae-covered",
						investigationId: "inv-covered",
						ordinal: 10,
						generation: 2,
					},
					{
						id: "ae-behind",
						investigationId: "inv-behind",
						ordinal: 12,
						generation: 2,
					},
					{
						id: "ae-diff-gen",
						investigationId: "inv-diff-gen",
						ordinal: 5,
						generation: 3,
					},
				]),
			},
			threadRead: {
				findMany: vi
					.fn()
					.mockResolvedValueOnce([])
					.mockResolvedValueOnce([
						{ investigationId: "inv-covered", generation: 2, ordinal: 10 },
						{ investigationId: "inv-behind", generation: 2, ordinal: 9 },
						{ investigationId: "inv-diff-gen", generation: 2, ordinal: 99 },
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

		expect(prismaMock.attentionEvent.findMany).toHaveBeenCalledWith({
			where: {
				readAt: null,
				investigationId: { in: ["inv-covered", "inv-behind", "inv-diff-gen"] },
			},
			select: {
				id: true,
				investigationId: true,
				ordinal: true,
				generation: true,
			},
		});
		expect(prismaMock.threadRead.findMany).toHaveBeenCalledTimes(2);
		const idUpdates = prismaMock.attentionEvent.updateMany.mock.calls.filter(
			(args) => "id" in (args[0]?.where ?? {}),
		);
		expect(idUpdates.map((args) => args[0])).toEqual([
			{
				where: { id: { in: ["ae-covered"] }, readAt: null },
				data: { readAt: now },
			},
		]);
	});
});

describe("AttentionService.onApplicationBootstrap", () => {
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
						investigationId: "inv-covered",
						ordinal: 10,
						generation: 2,
					},
					{
						id: "ae-behind",
						investigationId: "inv-behind",
						ordinal: 12,
						generation: 2,
					},
					{
						id: "ae-diff-gen",
						investigationId: "inv-diff-gen",
						ordinal: 5,
						generation: 3,
					},
				]),
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
			threadRead: {
				findMany: vi.fn().mockResolvedValue([
					{ investigationId: "inv-covered", generation: 2, ordinal: 10 },
					{ investigationId: "inv-behind", generation: 2, ordinal: 9 },
					{ investigationId: "inv-diff-gen", generation: 2, ordinal: 99 },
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
			service.onApplicationBootstrap();
			for (let i = 0; i < 10; i++) await Promise.resolve();

			expect(windowMock.registerPosition).toHaveBeenCalledTimes(1);
			expect(prismaMock.attentionEvent.findMany).toHaveBeenCalledWith({
				where: { readAt: null },
				select: {
					id: true,
					investigationId: true,
					ordinal: true,
					generation: true,
				},
			});
			expect(prismaMock.attentionEvent.updateMany).toHaveBeenCalledWith({
				where: { id: { in: ["ae-covered"] }, readAt: null },
				data: { readAt: now },
			});
		} finally {
			service.onApplicationShutdown();
			vi.useRealTimers();
			vi.restoreAllMocks();
		}
	});
});
