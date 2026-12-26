// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The person manages a thread's scheduled items over HTTP. */
import { createPairingLink, prismaPairingStore, READ_SCOPE } from "@prismalens/auth";
import { type CronFire, type CronJob, defaultSpec } from "@prismalens/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import { DAY, holdAppLoops, hour, record, scheduledKit, shape } from "./support/scheduled.js";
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

const refusal = async (res: Response) => {
	const body = (await res.json()) as { code?: string; message?: string };
	return { status: res.status, code: body.code, message: body.message };
};

async function idle(): Promise<string> {
	const made = await (await pl.prisma()).investigation.create({
		data: { kind: "chat", status: "completed", harness: "claude-code", title: "managed", lastTurnOutcome: "answered" },
	});
	return made.id;
}

/** Runs `work` with the jobs-per-thread limit at `jobs`. */
async function withLimit(jobs: number, work: () => Promise<void>) {
	const { setting } = await pl.prisma();
	const before = await setting.findUnique({ where: { key: "threads.list" } });
	const value = JSON.stringify({ settleAfterDays: 7, cron: { jobs } });
	await setting.upsert({ where: { key: "threads.list" }, create: { key: "threads.list", value }, update: { value } });
	try {
		await work();
	} finally {
		if (before) await setting.update({ where: { key: "threads.list" }, data: { value: before.value } });
		else await setting.delete({ where: { key: "threads.list" } });
	}
}

const create = { schedule: "0 * * * *", prompt: "Check memory", name: "memory" };

describe("PATCH a job", () => {
	it("changes only the fields given", async () => {
		const id = await idle();
		const job = await kit.job(id, "before");
		const path = `/threads/${id}/cron/${job.id}`;
		let expected = (await kit.jobView(id, job.id)) as CronJob;
		for (const change of [{ prompt: "new prompt" }, { name: "after" }, { skipIfBusy: true }]) {
			expected = { ...expected, ...change };
			expect(await kit.call<CronJob>("PATCH", path, change)).toEqual(expected);
			expect(await kit.jobView(id, job.id)).toEqual(expected);
		}
	});

	it("moves `next` with the schedule", async () => {
		const id = await idle();
		const job = await kit.job(id, "moved");
		const before = (await kit.jobView(id, job.id)) as CronJob;
		const at = new Date();
		at.setHours(3, 15, 0, 0);
		if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1);

		const view = await kit.call<CronJob>("PATCH", `/threads/${id}/cron/${job.id}`, { schedule: "15 3 * * *" });

		const recurrence = { type: "cron", expr: "15 3 * * *", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
		expect(view).toEqual({ ...before, schedule: "15 3 * * *", recurrence, next: at.toISOString() });
	});

	it.each([
		["invalid", "every single day"],
		["too frequent", "* * * * *"],
	])("refuses an %s schedule with 400 and changes nothing", async (_why, schedule) => {
		const id = await idle();
		const job = await kit.job(id, "kept");
		const before = await kit.jobRow(job.id);

		const res = await kit.send("PATCH", `/threads/${id}/cron/${job.id}`, { schedule, prompt: "not saved" });

		expect(res.status).toBe(400);
		expect(await kit.jobRow(job.id)).toEqual(before);
	});
});

describe("POST a job", () => {
	it("is the user's own, and works after 7 silent days though the agent's tool is still refused", async () => {
		const id = await idle();
		await (await pl.prisma()).investigation.update({ where: { id }, data: { lastPersonMessageAt: new Date(Date.now() - 8 * DAY) } });

		const made = await kit.call<CronJob>("POST", `/threads/${id}/cron`, create);

		expect(made).toMatchObject({ ...create, createdBy: "user", recurring: true, skipIfBusy: false, paused: null, pending: false, skipped: 0, lastFiredAt: null });
		expect(made.next).toBe(hour(1).toISOString());
		expect(await kit.jobs(id)).toEqual([made]);
		const answer = await (await toolClient(pl, id))("pl_cron_create", create);
		expect([answer.isError, answer.value.error, answer.value.message]).toEqual([true, "disabled", "The user has not written in this thread for 7 days."]);
	});

	it("refuses a settled thread with 409", async () => {
		const id = await idle();
		expect((await kit.send("POST", `/threads/${id}/settle`, { settled: true })).status).toBe(200);

		const res = await kit.send("POST", `/threads/${id}/cron`, create);

		expect(res.status).toBe(409);
		expect(await (await pl.prisma()).cronJob.count({ where: { investigationId: id } })).toBe(0);
	});

	it("refuses past the limit with 409 and the limit's message, while Run now still works there", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "only");
		await withLimit(1, async () => {
			expect(await refusal(await kit.send("POST", `/threads/${id}/cron`, create))).toEqual({
				status: 409,
				code: "CONFLICT",
				message: "This thread already has 1 schedule, its limit.",
			});
			expect((await kit.send("POST", `/threads/${id}/cron/${job.id}/run`)).status).toBe(200);
		});
		expect((await kit.jobs(id)).map((j) => j.id)).toEqual([job.id]);
	});
});

describe("Run now", () => {
	it("starts one turn, records it as runNow and leaves the job's next time", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "manual", { nextAt: hour(2) });

		const fire = await kit.call<CronFire>("POST", `/threads/${id}/cron/${job.id}/run`);
		await kit.beat(id);
		await kit.beat(id);

		expect([fire.jobId, fire.runNow]).toEqual([job.id, true]);
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, new Date(fire.dueAt), "delivered", { runNow: true }),
		]);
		expect(await kit.prompts(id)).toEqual(['[From the schedule "manual", not the user]\nprompt of manual']);
		expect((await kit.jobView(id, job.id))?.next).toBe(hour(2).toISOString());
	});

	it("is refused with 409 while a fire is already waiting", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "waiting", { nextAt: new Date(Date.now() - 1000) });
		await kit.tick(new Date());

		expect(await refusal(await kit.send("POST", `/threads/${id}/cron/${job.id}/run`))).toEqual({
			status: 409,
			code: "CONFLICT",
			message: "Its last message is still waiting to be sent.",
		});
		expect((await kit.fires(id, job.id)).map((f) => f.outcome)).toEqual(["waiting"]);
	});

	it("is refused with 409 while the job is stopped", async () => {
		const { id } = await kit.held();
		const job = await kit.job(id, "stopped");
		await kit.stop(id);

		expect(await refusal(await kit.send("POST", `/threads/${id}/cron/${job.id}/run`))).toEqual({
			status: 409,
			code: "CONFLICT",
			message: "Stop paused this thread's schedules. Resume them first.",
		});
		expect(await kit.fires(id, job.id)).toEqual([]);
	});
});

describe("A schedule that was deleted", () => {
	it("refuses Run now with 404 and says it is gone", async () => {
		const id = await idle();
		const job = await kit.job(id, "deleted");
		expect((await kit.send("DELETE", `/threads/${id}/cron/${job.id}`)).status).toBe(200);

		expect(await refusal(await kit.send("POST", `/threads/${id}/cron/${job.id}/run`))).toEqual({
			status: 404,
			code: "NOT_FOUND",
			message: "That schedule is gone.",
		});
	});
});

describe("GET scheduled", () => {
	it("lists timed items soonest first, then pull requests, then paused ones, and counts what Resume brings back", async () => {
		const prisma = await pl.prisma();
		const id = await idle();
		const late = await kit.job(id, "late", { nextAt: hour(3) });
		const mid = await kit.job(id, "mid", { nextAt: hour(2) });
		const paused = await kit.job(id, "paused", { nextAt: hour(1), pausedAt: new Date() });
		const wake = await prisma.threadWake.create({
			data: { investigationId: id, kind: "agent", at: hour(1), reason: "look again", payload: "{}" },
		});
		const url = "https://github.com/acme/shop/pull/1";
		const pr = await prisma.pullRequest.create({
			data: { investigationId: id, host: "github", url, repo: "acme/shop", number: 1, title: "t", source: "branch", state: "open", headSha: "c1" },
		});
		const sub = await prisma.prSubscription.create({
			data: { investigationId: id, prId: pr.id, url, createdBy: "user", state: "active", spec: JSON.stringify(defaultSpec("user")), since: new Date() },
		});
		const label = (i: Awaited<ReturnType<typeof kit.scheduled>>["items"][number]) =>
			i.type === "cron" ? i.job.id : i.type === "wake" ? i.id : i.subscriptionId;

		const all = await kit.scheduled(id);
		expect(all.items.map(label)).toEqual([wake.id, mid.id, late.id, sub.id, paused.id]);
		expect(all.items[0]).toEqual({ type: "wake", id: wake.id, at: hour(1).toISOString(), reason: "look again", paused: false });
		expect(all.items[3]).toEqual({ type: "pr", subscriptionId: sub.id, prId: pr.id, url, createdBy: "user", lastDeliveredAt: null, paused: false });
		expect(all.stopped).toBe(0);

		const stoppedAt = new Date();
		await prisma.cronJob.update({ where: { id: mid.id }, data: { stoppedAt } });
		await prisma.threadWake.update({ where: { id: wake.id }, data: { stoppedAt } });
		const after = await kit.scheduled(id);
		expect(after.items.map(label).slice(0, 2)).toEqual([late.id, sub.id]);
		expect(after.items.map(label).slice(2).sort()).toEqual([wake.id, mid.id, paused.id].sort());
		expect(after.stopped).toBe(2);
	});
});

describe("A view-only device", () => {
	it.each([
		["create", "POST", "/cron", create],
		["update", "PATCH", "/cron/JOB", { prompt: "x" }],
		["run", "POST", "/cron/JOB/run", {}],
		["delete", "DELETE", "/cron/JOB", undefined],
		["resume", "POST", "/scheduled/resume", {}],
	])("cannot %s", async (_what, method, path, body) => {
		const link = await createPairingLink(prismaPairingStore(await pl.prisma()), { label: "viewer", scopes: [READ_SCOPE] });
		const paired = await fetch(`${pl.url}/api/pairing/redeem`, {
			method: "POST",
			headers: { "content-type": "application/json", origin: pl.url },
			body: JSON.stringify({ token: link.token, name: "viewer" }),
		});
		const cookie = paired.headers.getSetCookie().find((c) => c.startsWith("prismalens.device."))?.split(";")[0] ?? "";
		const id = await idle();
		const job = await kit.job(id, "guarded", { stoppedAt: new Date() });
		const before = await kit.jobRow(job.id);

		const res = await fetch(`${pl.url}/api/threads/${id}${path.replace("JOB", job.id)}`, {
			method,
			headers: { "content-type": "application/json", origin: pl.url, cookie },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});

		const { VIEW_ONLY } = await import("../../src/core/auth/owner.js");
		expect(await refusal(res)).toEqual({ status: 403, code: "FORBIDDEN", message: VIEW_ONLY });
		expect(await (await pl.prisma()).cronJob.findMany({ where: { investigationId: id } })).toEqual([before]);
	});
});
