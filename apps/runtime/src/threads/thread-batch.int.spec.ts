// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "../../../test/scenarios/support/scenario-app.js";
import { batchHelpers } from "../../../test/scenarios/support/thread-batch.js";
import { ThreadBatchService } from "./thread-batch.service.js";

vi.setConfig({ testTimeout: 30_000 });

const pl = new ScenarioApp();
const { send, count, apply, undo, thread, row, feedIds, clear } = batchHelpers(pl);
const service = () => pl.resolve<ThreadBatchService>(ThreadBatchService) as ThreadBatchService;

beforeAll(async () => {
	await pl.boot();
}, 60_000);
afterAll(async () => {
	await pl.dispose();
}, 30_000);

/** The instant every batch here is applied at. */
let t0 = 0;
beforeEach(async () => {
	await clear();
	t0 = Date.now();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(t0);
});
afterEach(() => {
	vi.useRealTimers();
});

const HOUR = 3_600_000;
/** Each thread's own state before the batch, and the column the action writes. */
const CASES = [
	["delete", "deleteAt"],
	["archive", "archivedAt"],
	["settle", "settledAt"],
] as const;

async function applied(action: string) {
	const old = new Date(t0 - HOUR);
	const a = await thread({ lastActivityAt: old, updatedAt: old });
	const b = await thread({ lastActivityAt: old, updatedAt: old, pinnedAt: old });
	const counted = await count(action, { ids: [a.id, b.id] });
	const result = await apply(counted.batchId);
	return { a, b, result };
}
const state = async (id: string) => {
	const r = await row(id);
	return r && { status: r.status, settledAt: r.settledAt, archivedAt: r.archivedAt, pinnedAt: r.pinnedAt, deleteAt: r.deleteAt };
};

describe.each(CASES)("Undo of %s", (action, column) => {
	it("is open until 8 seconds after apply, restores each thread's state at 7 seconds, and a second Undo restores 0", async () => {
		const { a, b, result } = await applied(action);
		expect(result.undoUntil).toBe(new Date(t0 + 8_000).toISOString());
		expect((await row(a.id))?.[column] != null).toBe(true);

		vi.setSystemTime(t0 + 7_000);
		expect(await undo(result.batchId)).toEqual({ batchId: result.batchId, restored: 2 });

		const untouched = { status: "completed", settledAt: null, archivedAt: null, deleteAt: null };
		expect([await state(a.id), await state(b.id)]).toEqual([
			{ ...untouched, pinnedAt: null },
			{ ...untouched, pinnedAt: b.pinnedAt },
		]);
		expect(await feedIds()).toEqual([a.id, b.id].sort());
		expect((await undo(result.batchId)).restored).toBe(0);
	});

	it("answers 409 Already ended after 8 seconds and changes nothing", async () => {
		const { a, result } = await applied(action);
		const after = await state(a.id);
		vi.setSystemTime(t0 + 8_001);

		const res = await send(`/threads/batch/${result.batchId}/undo`, {});

		expect([res.status, res.body.message]).toEqual([409, "Already ended"]);
		expect(await state(a.id)).toEqual(after);
	});
});

describe("purge", () => {
	it("removes a deleted thread only once its deadline has passed", async () => {
		const { a, b } = await applied("delete");

		await service().purge(new Date(t0 + 7_000));
		expect([(await row(a.id))?.id, (await row(b.id))?.id]).toEqual([a.id, b.id]);
		await service().purge(new Date(t0 + 8_001));

		expect([await row(a.id), await row(b.id)]).toEqual([null, null]);
	});

	it("keeps an undone delete", async () => {
		const { a, result } = await applied("delete");
		await service().undo(result.batchId);

		await service().purge(new Date(t0 + 60_000));

		expect((await row(a.id))?.id).toBe(a.id);
	});
});

describe("a restart inside the Undo window", () => {
	it("keeps the thread hidden and Undo working before the deadline", async () => {
		const { a, b, result } = await applied("delete");
		await pl.stop();
		vi.setSystemTime(t0 + 5_000);
		await pl.boot();

		expect(await feedIds()).toEqual([]);
		expect((await row(a.id))?.id).toBe(a.id);
		expect((await undo(result.batchId)).restored).toBe(2);
		expect(await feedIds()).toEqual([a.id, b.id].sort());
	});

	it("removes the thread after the deadline", async () => {
		const { a, b } = await applied("delete");
		await pl.stop();
		vi.setSystemTime(t0 + 9_000);
		await pl.boot();

		await eventually(async () => [await row(a.id), await row(b.id)], (rows) => rows.every((r) => r === null), "the boot purge");
		expect(await feedIds()).toEqual([]);
	});
});

describe("who settled a batch", () => {
	type Settled = { by: string; undoUntil?: string; actionId: string | null; pr?: number; thread?: object };
	const settledOf = async (id: string) =>
		(
			await pl.api<{ statuses: Record<string, { settled?: Settled }> }>("/threads/statuses", {
				method: "POST",
				body: { ids: [id] },
			})
		).statuses[id]?.settled;
	const old = () => new Date(t0 - HOUR);

	it("is the thread whose agent asked, and Undo takes it back", async () => {
		const asker = await thread({ title: "Release notes draft" });
		const a = await thread({ lastActivityAt: old(), updatedAt: old() });
		const counted = await service().count({ action: "settle", ids: [a.id] }, { byThread: asker.id, canRead: async () => true });
		const result = await service().apply(counted.batchId);

		expect(await settledOf(a.id)).toEqual({
			by: "thread",
			thread: { id: asker.id, title: "Release notes draft", gone: false },
			at: new Date(t0).toISOString(),
			undoUntil: result.undoUntil,
			actionId: counted.batchId,
		});
		await service().undo(counted.batchId);
		expect(await settledOf(a.id)).toBeUndefined();
	});

	it("is the person for a batch from the list, whatever settled the thread before; Undo puts the earlier reason back", async () => {
		const a = await thread({
			settledAt: new Date(t0 - 2 * HOUR),
			settledBy: '{"by":"merge","pr":418}',
			lastActivityAt: old(),
			updatedAt: old(),
		});
		const { batchId } = await count("settle", { ids: [a.id] });
		await apply(batchId);
		const now = await settledOf(a.id);
		expect([now?.by, now?.pr]).toEqual(["person", undefined]);

		await undo(batchId);
		const back = await row(a.id);
		expect([back?.settledAt, back?.settledBy]).toEqual([new Date(t0 - 2 * HOUR), '{"by":"merge","pr":418}']);
	});
});
