// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadBatchAction,
	UndoableBatches,
} from "@prismalens/contracts";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { ThreadBatchService } from "./thread-batch.service.js";

vi.setConfig({ testTimeout: 10_000 });

const pl = new ScenarioApp();

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
});
afterEach(() => {
	vi.useRealTimers();
});

async function thread(title: string): Promise<string> {
	const prisma = await pl.prisma();
	const row = await prisma.investigation.create({
		data: {
			kind: "chat",
			status: "completed",
			title,
			lastTurnOutcome: "answered",
		},
	});
	return row.id;
}

const batches = () => pl.resolve<ThreadBatchService>(ThreadBatchService)!;

/** Counts a batch over two fresh threads, as the agent of a third thread or as a person. */
async function count(action: ThreadBatchAction, as: "agent" | "person") {
	const ids = [await thread("one"), await thread("two")];
	const byThread = await thread("the agent's thread");
	const counted = await batches().count(
		{ action, ids },
		as === "agent" ? { byThread, canRead: async () => true } : undefined,
	);
	return { batchId: counted.batchId, byThread };
}

const listed = async (batchId: string) =>
	(await pl.api<UndoableBatches>("/threads/batch/undoable")).batches.filter(
		(b) => b.batchId === batchId,
	);

describe("GET /threads/batch/undoable", () => {
	it.each(["settle", "archive", "delete"] as const)(
		"lists an agent's applied %s with its thread, its count and its deadline",
		async (action) => {
			const { batchId, byThread } = await count(action, "agent");
			const result = await batches().apply(batchId);
			expect([result.done, typeof result.undoUntil]).toEqual([2, "string"]);
			expect(await listed(batchId)).toEqual([
				{
					batchId,
					action,
					byThread,
					done: 2,
					undoUntil: result.undoUntil,
				},
			]);
		},
	);

	it("leaves out a person's own batch", async () => {
		const { batchId } = await count("archive", "person");
		const result = await batches().apply(batchId);
		expect([result.done, typeof result.undoUntil]).toEqual([2, "string"]);
		expect(await listed(batchId)).toEqual([]);
	});

	it("leaves out a batch an agent only counted", async () => {
		const { batchId } = await count("archive", "agent");
		expect(await listed(batchId)).toEqual([]);
	});

	it("leaves out an agent's batch once it is undone", async () => {
		const { batchId } = await count("archive", "agent");
		await batches().apply(batchId);
		expect((await listed(batchId)).map((b) => b.batchId)).toEqual([batchId]);
		expect(await batches().undo(batchId)).toEqual({ batchId, restored: 2 });
		expect(await listed(batchId)).toEqual([]);
	});

	it("leaves out an agent's batch once its deadline has passed", async () => {
		const { batchId } = await count("archive", "agent");
		const { undoUntil } = await batches().apply(batchId);
		const deadline = Date.parse(undoUntil as string);

		vi.useFakeTimers({ toFake: ["Date"], now: deadline - 1_000 });
		expect((await listed(batchId)).map((b) => b.batchId)).toEqual([batchId]);
		vi.setSystemTime(deadline + 1_000);
		expect(await listed(batchId)).toEqual([]);
	});

	it("leaves out an agent's stop, which has no Undo", async () => {
		const { batchId } = await count("stop", "agent");
		const result = await batches().apply(batchId);
		expect(result.undoUntil).toBe(null);
		expect(await listed(batchId)).toEqual([]);
	});
});
