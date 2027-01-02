// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long a thread's schedule lasts. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	forceCronJob,
} from "./support/helpers-schedules.js";
import { ScenarioApp } from "./support/scenario-app.js";
import {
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
	forceCronJob(pl, jobId, { expiresAt, ...over });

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
