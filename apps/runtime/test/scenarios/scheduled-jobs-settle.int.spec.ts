// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What settling a thread does to its schedules. */
import {
	type SettlePreview,
	type SettleResponse,
	type ThreadStatusInfo,
} from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ThreadLifecycleService } from "../../src/threads/thread-lifecycle.service.js";
import { ScenarioApp } from "./support/scenario-app.js";
import {
	appModules,
	DAY,
	holdAppLoops,
	hour,
	record,
	scheduledKit,
	shape,
} from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp({ mcp: true });
const kit = scheduledKit(pl);

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
}, 90_000);
afterAll(async () => {
	await pl.dispose();
});

const said = (name: string, prompt = `prompt of ${name}`) =>
	`[From the schedule "${name}", not the user]\n${prompt}`;
/** Settles the thread; `end` runs the teardown pass just after Undo's window. */
async function settle(id: string) {
	const { undoUntil } = await kit.call<SettleResponse>("POST", `/threads/${id}/settle`, { settled: true });
	if (!undoUntil) throw new Error("Settle must return an Undo deadline");
	const deadline = Date.parse(undoUntil);
	const lifecycle = pl.resolve<ThreadLifecycleService>((await appModules()).ThreadLifecycleService)!;
	return {
		deadline,
		end: () => lifecycle.teardownDue(new Date(deadline + 1)),
	};
}

const status = async (id: string) =>
	(await kit.call<{ statuses: Record<string, ThreadStatusInfo> }>("POST", "/threads/statuses", { ids: [id] }))
		.statuses[id];

const wake = async (id: string, at: Date) =>
	(await kit.db()).threadWake.create({
		data: { threadId: id, kind: "agent", at, reason: "check revision 42", payload: "{}" },
	});
const wakeState = async (wakeId: string) =>
	(await (await kit.db()).threadWake.findUniqueOrThrow({ where: { id: wakeId } })).state;

describe("settling a thread with schedules", () => {
	it("keeps them switched as they were and drops only the message that waited, its next time standing", async () => {
		const id = await kit.finished();
		const due = new Date(Date.now() - 1000);
		const waiting = await kit.job(id, "waiting", { schedule: "0 0 1 1 *", nextAt: due });
		const pausedAt = new Date(Date.now() - DAY);
		const paused = await kit.job(id, "paused", { pausedAt });
		await kit.tick(new Date());
		const before = await kit.jobRow(waiting.id);
		expect(before.pendingSince).not.toBeNull();

		await (await settle(id)).end();
		await kit.beat(id);

		const after = await kit.jobRow(waiting.id);
		expect([after.pausedAt, after.stoppedAt, after.pendingSince, after.nextAt]).toEqual([null, null, null, before.nextAt]);
		expect((await kit.jobRow(paused.id)).pausedAt).toEqual(pausedAt);
		expect((await kit.fires(id, waiting.id)).map(shape)).toEqual([record(waiting, due, "cancelled")]);
		expect(await kit.prompts(id)).toEqual([]);
	});

	it("sends nothing inside the Undo window; after it the next due time sends to the thread, which is settled no more", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "goes on", { nextAt: hour(2) });
		const s = await settle(id);
		const inside = await kit.job(id, "due inside", { schedule: "0 0 1 1 *", nextAt: new Date(Date.now() - 1000) });
		expect(Date.now()).toBeLessThan(s.deadline);
		await kit.tick(new Date(s.deadline - 1));
		expect((await kit.jobRow(inside.id)).lastFiredAt).toBeNull();
		expect(await kit.prompts(id)).toEqual([]);
		await (await kit.db()).cronJob.delete({ where: { id: inside.id } });

		await s.end();
		expect((await status(id))?.settled).toBeDefined();
		await kit.beat(id, hour(2));

		expect(await kit.prompts(id)).toEqual([said("goes on")]);
		expect((await status(id))?.settled).toBeUndefined();
		expect((await kit.jobRow(job.id)).nextAt).toEqual(hour(3));
	});

	it("still ends a one-off agent wake", async () => {
		const id = await kit.finished();
		const { id: wakeId } = await wake(id, hour(1));

		await (await settle(id)).end();
		await kit.beat(id, hour(3));

		expect(await wakeState(wakeId)).toBe("cancelled");
		expect(await kit.prompts(id)).toEqual([]);
	});

	it("lets a person add a schedule to a settled thread, and refuses with 409 inside the Undo window", async () => {
		const id = await kit.finished();
		const s = await settle(id);
		const body = { schedule: "0 * * * *", prompt: "later", name: "later" };
		const early = await kit.send("POST", `/threads/${id}/cron`, body);
		expect(Date.now()).toBeLessThan(s.deadline);
		expect(early.status).toBe(409);

		await s.end();
		const res = await kit.send("POST", `/threads/${id}/cron`, body);

		expect(res.status).toBe(200);
		expect((await kit.jobs(id)).map((j) => j.name)).toEqual(["later"]);
	});

	it("keeps a Stop's hold: the job does not fire until resumed", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "stopped", { schedule: "0 0 1 1 *", stoppedAt: new Date(), nextAt: hour(1) });

		await (await settle(id)).end();
		await kit.beat(id, hour(3));

		expect((await kit.jobs(id)).map((j) => [j.id, j.paused])).toEqual([[job.id, "stopped"]]);
		expect(await kit.prompts(id)).toEqual([]);
		expect(await kit.resume(id)).toEqual({ resumed: 1 });
		await kit.beat(id, hour(3));
		expect(await kit.prompts(id)).toEqual([said("stopped")]);
	});

	it("counts no schedule in the preview, in what the settle says it ends or in the ended line", async () => {
		const id = await kit.finished();
		await kit.job(id, "nightly");
		await wake(id, hour(2));
		const preview = await kit.call<SettlePreview>("GET", `/threads/${id}/settle-preview`);
		expect(preview).toEqual({ wakes: 1, watches: 0, crons: 0, running: 0, worktrees: expect.any(Array) });

		const s = await settle(id);
		expect((await status(id))?.settled?.ends).toEqual({ wakes: 1, watches: 0, crons: 0 });
		await s.end();

		expect((await status(id))?.settled?.ends).toEqual({
			wakes: 1,
			watches: 0,
			crons: 0,
			doneAt: new Date(s.deadline + 1).toISOString(),
		});
		expect((await kit.row(id)).endedNote).toBe(
			"Settling ended 1 scheduled wake. Re-arm what you still need.",
		);
	});

	it("the quiet pass keeps a held schedule and, with nothing left to end, leaves the thread alone from then on", async () => {
		const id = await kit.finished();
		const db = await kit.db();
		const stoppedAt = new Date(Date.now() - 9 * DAY);
		const job = await kit.job(id, "held", { stoppedAt });
		const { id: wakeId } = await wake(id, hour(1));
		await db.threadWake.update({ where: { id: wakeId }, data: { stoppedAt } });
		await db.thread.update({ where: { id }, data: { lastActivityAt: stoppedAt, updatedAt: stoppedAt } });
		const lifecycle = pl.resolve<ThreadLifecycleService>((await appModules()).ThreadLifecycleService)!;
		const transactions = vi.spyOn(db, "$transaction");

		await lifecycle.autoSettle(new Date());
		const first = transactions.mock.calls.length;
		expect([await wakeState(wakeId), (await kit.jobRow(job.id)).stoppedAt]).toEqual(["cancelled", stoppedAt]);
		await lifecycle.autoSettle(new Date());

		expect(first).toBeGreaterThan(0);
		expect(transactions.mock.calls.length).toBe(first);
		transactions.mockRestore();
	});
});
