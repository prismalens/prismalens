// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long a thread's schedule lasts, and what settling its thread does to it. */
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
	MINUTE,
	midnight,
	record,
	scheduledKit,
	shape,
} from "./support/scheduled.js";
import { toolClient } from "./support/tool-client.js";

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

type View = { id: string; paused: string | null; next: string | null; expires: string | null };

const said = (name: string, prompt = `prompt of ${name}`) =>
	`[From the schedule "${name}", not the user]\n${prompt}`;
const views = async (id: string) =>
	(await kit.jobs(id)).map((j) => [j.id, j.paused, j.expires]);
const add = (id: string, body: Record<string, unknown>) =>
	kit.call<View & { next: string }>("POST", `/threads/${id}/cron`, {
		schedule: "0 * * * *",
		...body,
	});
const near = (iso: string | null, ms: number) =>
	iso !== null && Math.abs(Date.parse(iso) - ms) < 2 * MINUTE;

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

/** A recurring job the thread's agent makes with its own tool. */
async function agentJob(threadId: string, name: string) {
	const answer = await (await toolClient(pl, threadId))("pl_cron_create", {
		schedule: "0 * * * *",
		prompt: `prompt of ${name}`,
		name,
	});
	if (answer.isError) throw new Error(JSON.stringify(answer.value));
	const [job] = await kit.jobs(threadId);
	if (!job) throw new Error("the tool made no job");
	return job;
}
const endsAt = async (jobId: string, expiresAt: Date, over: Record<string, unknown> = {}) =>
	(await kit.db()).cronJob.update({ where: { id: jobId }, data: { expiresAt, ...over } });

describe("how long a schedule lasts", () => {
	it("a person's job answers expires null and still fires after 31 days", async () => {
		const id = await kit.finished();
		const job = await add(id, { prompt: "prompt of mine", name: "mine" });
		expect(job.expires).toBeNull();

		await kit.beat(id, new Date(Date.now() + 31 * DAY));

		expect(await kit.prompts(id)).toEqual([said("mine")]);
		expect(await views(id)).toEqual([[job.id, null, null]]);
	});

	it("a person's job stored with an old expiresAt answers expires null and still fires", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "old", { createdBy: "user", expiresAt: midnight(-2), nextAt: hour(1) });
		expect(await views(id)).toEqual([[job.id, null, null]]);

		await kit.beat(id, hour(1));

		expect(await kit.prompts(id)).toEqual([said("old")]);
		expect(await views(id)).toEqual([[job.id, null, null]]);
	});

	it("an agent's recurring job ends 30 days on: its last message goes out, then it is switched off, listed and silent", async () => {
		const id = await kit.finished();
		const made = await agentJob(id, "agents");
		expect(near(made.expires, Date.now() + 30 * DAY)).toBe(true);
		const end = new Date(hour(2).getTime() + 30 * MINUTE);
		await endsAt(made.id, end, { nextAt: hour(2) });

		await kit.beat(id, hour(2));
		await kit.beat(id, hour(3));
		await kit.beat(id, hour(4));

		expect(await kit.prompts(id)).toEqual([said("agents")]);
		expect((await kit.jobs(id)).map((j) => [j.id, j.paused, j.next, j.expires])).toEqual([
			[made.id, "paused", null, end.toISOString()],
		]);
	});

	it("an agent's job found past its end sends nothing and stays, switched off", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "late", { createdBy: "agent", expiresAt: midnight(-1), nextAt: hour(1) });

		await kit.beat(id, hour(1));

		expect(await kit.prompts(id)).toEqual([]);
		expect(await views(id)).toEqual([[job.id, "paused", midnight(-1).toISOString()]]);
	});

	it("switching an ended job on gives a whole new term from now, a future next and no missed record, and it fires", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "again", {
			createdBy: "agent",
			expiresAt: midnight(-3),
			nextAt: midnight(-2),
			pausedAt: midnight(-2),
		});

		const view = await kit.call<View>("PATCH", `/threads/${id}/cron/${job.id}`, { paused: false });

		expect([view.paused, near(view.expires, Date.now() + 30 * DAY)]).toEqual([null, true]);
		expect(Date.parse(view.next as string)).toBeGreaterThan(Date.now());
		expect(await kit.fires(id, job.id)).toEqual([]);
		await kit.beat(id, new Date(view.next as string));
		expect(await kit.prompts(id)).toEqual([said("again")]);
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, new Date(view.next as string), "delivered"),
		]);
	});

	it("a one-time job is gone once its message was delivered", async () => {
		const id = await kit.finished();
		const job = await add(id, { prompt: "prompt of once", name: "once", recurring: false });

		await kit.beat(id, new Date(job.next));

		expect(await kit.prompts(id)).toEqual([said("once")]);
		expect(await kit.jobs(id)).toEqual([]);
	});
});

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
		expect(preview).toEqual({ wakes: 1, watches: 0, commands: 0, running: 0, worktrees: expect.any(Array) });

		const s = await settle(id);
		expect((await status(id))?.settled?.ends).toEqual({ wakes: 1, watches: 0 });
		await s.end();

		expect((await status(id))?.settled?.ends).toEqual({
			wakes: 1,
			watches: 0,
			commands: 0,
			doneAt: new Date(s.deadline + 1).toISOString(),
		});
		expect((await kit.row(id)).endedNote).toBe(
			"Settling ended 1 scheduled wake. Re-arm what you still need.",
		);
	});
});
