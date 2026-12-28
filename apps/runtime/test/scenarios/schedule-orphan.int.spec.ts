// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A person's schedule outlives its thread; an agent's own goes with it. */
import { randomUUID } from "node:crypto";
import type { ThreadSchedule } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import { holdAppLoops, hour, scheduledKit } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const kit = scheduledKit(pl);

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code", threadTitles: { enabled: false } } });
}, 90_000);

afterAll(async () => {
	await pl.dispose();
});

/** Deletes a thread as the app does: an Undo time first, then the removal. */
async function deleteThread(id: string) {
	const { batchId } = await kit.call<{ batchId: string }>("POST", "/threads/batch/count", { action: "delete", ids: [id] });
	const { undoUntil } = await kit.call<{ undoUntil: string }>("POST", `/threads/batch/${batchId}/apply`, {});
	return {
		undo: () => kit.call("POST", `/threads/batch/${batchId}/undo`, {}),
		remove: async () => {
			const { ThreadBatchService } = await import("../../src/threads/thread-batch.service.js");
			const batches = pl.resolve<InstanceType<typeof ThreadBatchService>>(ThreadBatchService);
			if (!batches) throw new Error("the app provides no ThreadBatchService");
			await batches.purge(new Date(Date.parse(undoUntil) + 1));
		},
	};
}

/** Every listed schedule of these ids, as [thread, fault, switched off]. */
async function listed(...ids: string[]) {
	const { inThreads } = await kit.call<{ inThreads: ThreadSchedule[] }>("GET", "/schedules");
	return inThreads.filter((s) => ids.includes(s.job.id)).map((s) => [s.job.id, s.threadId, s.fault, s.job.paused]);
}

const gone = { kind: "thread_gone" };
const fireCount = async (jobId: string) => (await pl.prisma()).cronFire.count({ where: { jobId } });
const move = (jobId: string, threadId: string) => kit.send("PATCH", `/schedules/in-threads/${jobId}/thread`, { threadId });
const answer = async (res: Response) => [res.status, ((await res.json()) as { message: string }).message];

/** A thread with a person's schedule, removed for good. */
async function orphan(over: Record<string, unknown> = {}) {
	const id = await kit.finished();
	const job = await kit.job(id, "mine", { createdBy: "user", nextAt: hour(1), ...over });
	await (await deleteThread(id)).remove();
	return job;
}

describe("A schedule whose thread is deleted", () => {
	it("shows the thread gone and does not fire during the Undo time, and Undo brings it back as it was", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "mine", { createdBy: "user", nextAt: hour(1) });
		const before = await kit.jobRow(job.id);

		const deleted = await deleteThread(id);
		expect(await listed(job.id)).toEqual([[job.id, null, gone, null]]);
		await kit.tick(hour(1));
		expect([await kit.jobRow(job.id), await fireCount(job.id)]).toEqual([before, 0]);
		await deleted.undo();

		expect(await listed(job.id)).toEqual([[job.id, id, null, null]]);
		expect(await kit.jobRow(job.id)).toEqual(before);
	});

	it("keeps a person's schedule with no thread once it is removed, and drops the agent's own", async () => {
		const id = await kit.finished();
		const mine = await kit.job(id, "mine", { createdBy: "user", nextAt: hour(1), pendingSince: new Date() });
		const theirs = await kit.job(id, "theirs", { createdBy: "agent" });

		await (await deleteThread(id)).remove();
		await kit.tick(hour(1));

		expect(await listed(mine.id, theirs.id)).toEqual([[mine.id, null, gone, null]]);
		expect(await kit.jobRow(mine.id)).toEqual({ ...mine, threadId: null, pendingSince: null });
		expect(await (await pl.prisma()).cronJob.count({ where: { id: theirs.id } })).toBe(0);
		expect(await fireCount(mine.id)).toBe(0);
	});

	it("fires on the thread picked for it at its next time, without sending what passed", async () => {
		const job = await orphan({ nextAt: hour(-5) });
		const next = await kit.finished();

		const res = await move(job.id, next);

		expect(res.status).toBe(200);
		expect((await res.json()) as ThreadSchedule).toMatchObject({ threadId: next, fault: null, job: { id: job.id, next: hour(1).toISOString() } });
		await kit.beat(next, hour(1));
		expect((await kit.fires(next, job.id)).map((f) => [f.dueAt, f.outcome])).toEqual([[hour(1).toISOString(), "delivered"]]);
	});

	it("refuses a thread that is unknown or deleted, and a schedule whose thread is still there", async () => {
		const job = await orphan();
		const deleted = await kit.finished();
		await deleteThread(deleted);
		const live = await kit.finished();
		const attached = await kit.job(live, "attached", { createdBy: "user" });

		expect(await answer(await move(job.id, randomUUID()))).toEqual([404, "That thread is gone."]);
		expect(await answer(await move(job.id, deleted))).toEqual([404, "That thread is gone."]);
		expect(await answer(await move(attached.id, live))).toEqual([409, "Its thread is still there."]);
		expect(await listed(job.id)).toEqual([[job.id, null, gone, null]]);
	});

	it("asks for a new time before it moves a one-time schedule whose time passed", async () => {
		const at = hour(-1);
		const job = await orphan({ recurring: false, nextAt: at, recurrence: JSON.stringify({ type: "once", at: at.toISOString() }) });
		const next = await kit.finished();

		expect(await answer(await move(job.id, next))).toEqual([400, "Its time has passed. Give it a new time first."]);
		expect((await kit.jobRow(job.id)).threadId).toBeNull();
	});

	it("is switched, edited and deleted with no thread", async () => {
		const job = await orphan();
		const path = `/schedules/in-threads/${job.id}`;

		const off = await kit.call<ThreadSchedule>("PATCH", path, { paused: true, name: "renamed" });
		expect([off.job.paused, off.job.name, off.threadId, off.fault]).toEqual(["paused", "renamed", null, gone]);
		const on = await kit.call<ThreadSchedule>("PATCH", path, { paused: false });
		expect([on.job.paused, on.fault]).toEqual([null, gone]);

		expect(await kit.call("DELETE", path)).toEqual({ removed: true });
		expect(await listed(job.id)).toEqual([]);
	});
});
