// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** When a thread's schedule sends: a zone, an interval or one time, and what a missed time does. */
import type { CronJob, RecurrenceInput } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";
import { DAY, holdAppLoops, hour, MINUTE, record, scheduledKit, shape } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const kit = scheduledKit(pl);
const host = Intl.DateTimeFormat().resolvedOptions().timeZone;

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
	await pl.api("/settings/harness", { method: "PATCH", body: { harness: "claude-code" } });
}, 90_000);

afterAll(async () => {
	await pl.dispose();
});

async function idle(): Promise<string> {
	const made = await (await pl.prisma()).thread.create({
		data: { status: "completed", harness: "claude-code", title: "times", lastTurnOutcome: "answered" },
	});
	return made.id;
}

const said = (name: string) => `[From the schedule "${name}", not the user]\nprompt of ${name}`;
const later = (from: Date | string, ms: number) => new Date(new Date(from).getTime() + ms);
const post = (id: string, body: Record<string, unknown>) =>
	kit.call<CronJob>("POST", `/threads/${id}/cron`, { prompt: "prompt of timed", name: "timed", ...body });
const patch = (id: string, jobId: string, body: Record<string, unknown>) =>
	kit.call<CronJob>("PATCH", `/threads/${id}/cron/${jobId}`, body);

/** 09:30 in Kathmandu is 03:45Z all year. */
const zoned = { type: "cron", expr: "30 9 * * *", timezone: "Asia/Kathmandu" } as const;
function nextZoned(): Date {
	const d = new Date();
	d.setUTCHours(3, 45, 0, 0);
	if (d.getTime() <= Date.now()) d.setUTCDate(d.getUTCDate() + 1);
	return d;
}
const interval = (everyMinutes: number, anchorAt: Date) =>
	({ type: "interval", everyMinutes, anchorAt: anchorAt.toISOString() }) as const;
const onceAt = (at: Date) => ({ type: "once", at: at.toISOString() }) as const;

/** What a newly made or newly timed job shows. */
const times = (j: CronJob) => ({
	schedule: j.schedule,
	recurrence: j.recurrence,
	missedPolicy: j.missedPolicy,
	recurring: j.recurring,
	next: j.next,
	expires: j.expires,
});

function kinds() {
	const anchor = new Date(Date.now() - MINUTE);
	const at = later(new Date(), DAY);
	return {
		zoned: { recurrence: zoned, schedule: "30 9 * * *", recurring: true, next: nextZoned().toISOString() },
		interval: { recurrence: interval(120, anchor), schedule: "Every 2 hours", recurring: true, next: later(anchor, 120 * MINUTE).toISOString() },
		once: { recurrence: onceAt(at), schedule: "Once", recurring: false, next: at.toISOString() },
	};
}
const KINDS = ["zoned", "interval", "once"] as const;

describe("Creating and editing over HTTP", () => {
	it.each(KINDS)("POST keeps a %s recurrence and lists it with its next time", async (kind) => {
		const id = await idle();
		const { recurrence, schedule, recurring, next } = kinds()[kind];

		const made = await post(id, { recurrence, missedPolicy: "skip" });

		expect(times(made)).toEqual({ schedule, recurrence, missedPolicy: "skip", recurring, next, expires: null });
		expect(await kit.jobs(id)).toEqual([made]);
	});

	it.each(KINDS)("PATCH moves a job to a %s recurrence and keeps its missed policy", async (kind) => {
		const id = await idle();
		const { recurrence, schedule, recurring, next } = kinds()[kind];
		const made = await post(id, { schedule: "0 * * * *", missedPolicy: "skip" });

		const view = await patch(id, made.id, { recurrence });

		expect(times(view)).toEqual({ schedule, recurrence, missedPolicy: "skip", recurring, next, expires: null });
		expect(await kit.jobs(id)).toEqual([view]);
	});

	it("PATCH takes five cron fields back in the host's zone, and a missed policy on its own", async () => {
		const id = await idle();
		const made = await post(id, { recurrence: zoned });
		expect(made.missedPolicy).toBe("run_once");

		const byFields = await patch(id, made.id, { schedule: "0 * * * *" });
		expect(times(byFields)).toEqual({
			schedule: "0 * * * *",
			recurrence: { type: "cron", expr: "0 * * * *", timezone: host },
			missedPolicy: "run_once",
			recurring: true,
			next: hour(1).toISOString(),
			expires: null,
		});

		expect(await patch(id, made.id, { missedPolicy: "skip" })).toEqual({ ...byFields, missedPolicy: "skip" });
	});

	it.each([
		["both schedule and recurrence", { schedule: "0 * * * *", recurrence: zoned }],
		["neither schedule nor recurrence", {}],
	])("POST refuses %s with 400 and makes nothing", async (_what, body) => {
		const id = await idle();

		const res = await kit.send("POST", `/threads/${id}/cron`, { prompt: "p", ...body });

		expect(res.status).toBe(400);
		expect(await res.text()).toContain("Pass either schedule or recurrence.");
		expect(await kit.jobs(id)).toEqual([]);
	});

	it.each<[string, () => RecurrenceInput, string]>([
		["a time that has passed", () => onceAt(new Date(Date.now() - MINUTE)), "That time has passed. Pick a later one."],
	])("refuses %s on POST and PATCH, changing nothing", async (_what, recurrence, message) => {
		const id = await idle();
		const job = await kit.job(id, "kept");
		const before = await kit.jobRow(job.id);

		for (const res of [
			await kit.send("POST", `/threads/${id}/cron`, { prompt: "p", recurrence: recurrence() }),
			await kit.send("PATCH", `/threads/${id}/cron/${job.id}`, { recurrence: recurrence() }),
		]) {
			expect(res.status).toBe(400);
			expect(((await res.json()) as { message: string }).message).toBe(message);
		}
		expect(await (await pl.prisma()).cronJob.findMany({ where: { threadId: id } })).toEqual([before]);
	});

	it("takes times 4 minutes apart on POST and PATCH", async () => {
		const id = await idle();
		const kept = await kit.job(id, "kept");
		const recurrence = { type: "cron", expr: "*/4 * * * *", timezone: "UTC" } as const;
		const FOUR = 4 * MINUTE;
		const due = () => new Date((Math.floor(Date.now() / FOUR) + 1) * FOUR).toISOString();

		for (const save of [() => post(id, { recurrence }), () => patch(id, kept.id, { recurrence })]) {
			// Two readings: the request may straddle a due time.
			const first = due();
			const saved = await save();
			const nexts = [first, due()];

			expect([saved.schedule, saved.recurrence]).toEqual(["*/4 * * * *", recurrence]);
			expect(nexts).toContain(saved.next);
			expect((await kit.jobRow(saved.id)).nextAt?.toISOString()).toBe(saved.next);
		}
	});
});

describe("A one-time job made to repeat", () => {
	const made = async (createdBy: "agent" | "user") => {
		const id = await idle();
		const job = await kit.job(id, createdBy, { createdBy, recurring: false });
		const before = Date.now();
		const view = await patch(id, job.id, { recurrence: interval(60, new Date()) });
		return { view, before, after: Date.now() };
	};

	it("ends after the `expiresDays` term when it is the agent's, and never when it is a person's", async () => {
		const { setting } = await pl.prisma();
		const value = JSON.stringify({ settleAfterDays: 7, cron: { expiresDays: 10 } });
		await setting.upsert({ where: { key: "threads.list" }, create: { key: "threads.list", value }, update: { value } });
		try {
			const agents = await made("agent");
			const ends = Date.parse(agents.view.expires ?? "");
			expect(agents.view.recurring).toBe(true);
			expect(ends).toBeGreaterThanOrEqual(agents.before + 10 * DAY);
			expect(ends).toBeLessThanOrEqual(agents.after + 10 * DAY);

			const persons = await made("user");
			expect([persons.view.recurring, persons.view.expires]).toEqual([true, null]);
		} finally {
			await setting.delete({ where: { key: "threads.list" } });
		}
	});
});

describe("Sending at its times", () => {
	it("sends a zoned cron at that zone's time, not before", async () => {
		const id = await kit.finished();
		const due = nextZoned();
		const made = await post(id, { recurrence: zoned });

		await kit.beat(id, later(due, -MINUTE));
		expect(await kit.fires(id, made.id)).toEqual([]);

		await kit.beat(id, due);
		expect((await kit.fires(id, made.id)).map(shape)).toEqual([record(made, due, "delivered")]);
		expect(await kit.prompts(id)).toEqual([said("timed")]);
		expect((await kit.jobView(id, made.id))?.next).toBe(later(due, DAY).toISOString());
	});

	it("sends an interval at each step from its anchor", async () => {
		const id = await kit.finished();
		const anchor = new Date(Date.now() - MINUTE);
		const made = await post(id, { recurrence: interval(7, anchor) });
		const first = later(anchor, 7 * MINUTE);
		const second = later(anchor, 14 * MINUTE);

		await kit.beat(id, first);
		await kit.beat(id, second);

		expect((await kit.fires(id, made.id)).map(shape)).toEqual([
			record(made, second, "delivered"),
			record(made, first, "delivered"),
		]);
		expect(await kit.prompts(id)).toEqual([said("timed"), said("timed")]);
		expect((await kit.jobView(id, made.id))?.next).toBe(later(anchor, 21 * MINUTE).toISOString());
	});

	it("sends a one-time schedule once and then drops it", async () => {
		const id = await kit.finished();
		const at = later(new Date(), 60 * MINUTE);
		const made = await post(id, { recurrence: onceAt(at) });

		await kit.beat(id, later(at, -MINUTE));
		expect(await kit.prompts(id)).toEqual([]);
		await kit.beat(id, at);
		await kit.beat(id, later(at, DAY));

		expect(await kit.jobs(id)).toEqual([]);
		expect((await kit.fires(id, made.id)).map(shape)).toEqual([record(made, at, "delivered")]);
		expect(await kit.prompts(id)).toEqual([said("timed")]);
	});
});

describe("A missed time", () => {
	const gap = async (missedPolicy: "run_once" | "skip") => {
		const id = await kit.finished();
		const anchor = new Date(Date.now() - MINUTE);
		const made = await post(id, { recurrence: interval(60, anchor), missedPolicy });
		const slot = (n: number) => later(anchor, n * 60 * MINUTE);
		await kit.beat(id, later(slot(4), 10 * MINUTE));
		return { id, made, slot };
	};

	it("`run_once` sends the latest once when PrismaLens is back, and records the rest as missed", async () => {
		const { id, made, slot } = await gap("run_once");

		expect((await kit.fires(id, made.id)).map(shape)).toEqual([
			record(made, slot(4), "delivered"),
			record(made, slot(1), "missed", { lastDueAt: slot(3).toISOString(), count: 3 }),
		]);
		expect(await kit.prompts(id)).toEqual([said("timed")]);
		expect((await kit.jobView(id, made.id))?.next).toBe(slot(5).toISOString());
	});

	it("`skip` records them all as missed, sends nothing and goes on to the next time", async () => {
		const { id, made, slot } = await gap("skip");
		const missed = record(made, slot(1), "missed", { lastDueAt: slot(4).toISOString(), count: 4 });

		expect((await kit.fires(id, made.id)).map(shape)).toEqual([missed]);
		expect(await kit.prompts(id)).toEqual([]);
		expect((await kit.jobView(id, made.id))?.next).toBe(slot(5).toISOString());

		await kit.beat(id, slot(5));
		expect((await kit.fires(id, made.id)).map(shape)).toEqual([record(made, slot(5), "delivered"), missed]);
		expect(await kit.prompts(id)).toEqual([said("timed")]);
	});

	it.each([
		["2 minutes late is sent", 2 * MINUTE, "delivered", 1],
		["more than 2 minutes late is not", 2 * MINUTE + 1, "missed", 0],
	] as const)("`skip`: a time %s", async (_what, late, outcome, sent) => {
		const id = await kit.finished();
		const at = later(new Date(), 60 * MINUTE);
		const made = await post(id, { recurrence: onceAt(at), missedPolicy: "skip" });

		await kit.beat(id, later(at, late));

		expect((await kit.fires(id, made.id)).map(shape)).toEqual([record(made, at, outcome)]);
		expect((await kit.prompts(id)).length).toBe(sent);
		expect(await kit.jobs(id)).toEqual([]);
	});
});

describe("Stored times that can't be read", () => {
	it.each([
		["broken JSON", '{"type":"cron",'],
		["an unknown type", '{"type":"yearly"}'],
		["a bad expression", '{"type":"cron","expr":"61 9 * * *","timezone":"UTC"}'],
		["an unknown time zone", '{"type":"cron","expr":"0 9 * * *","timezone":"Not/AZone"}'],
	])("%s: sends nothing, still lists, and sends again once given new times", async (_what, recurrence) => {
		const id = await kit.finished();
		const due = new Date(Date.now() - 1000);
		const bad = await kit.job(id, "bad", { nextAt: due, recurrence });
		const good = await kit.job(id, "good");

		await kit.beat(id);

		expect((await kit.jobs(id)).map((j) => [j.id, j.recurrence === null, j.next])).toEqual([
			[bad.id, true, null],
			[good.id, false, hour(2).toISOString()],
		]);
		expect((await kit.jobRow(bad.id)).nextAt).toEqual(due);
		expect(await kit.fires(id, bad.id)).toEqual([]);
		expect(await kit.prompts(id)).toEqual([]);

		const anchor = new Date(Date.now() - MINUTE);
		const repaired = await patch(id, bad.id, { recurrence: interval(10, anchor) });
		const next = later(anchor, 10 * MINUTE);
		expect([repaired.recurrence, repaired.next]).toEqual([interval(10, anchor), next.toISOString()]);

		await kit.beat(id, next);
		expect((await kit.fires(id, bad.id)).map(shape)).toEqual([record(bad, next, "delivered")]);
		expect(await kit.prompts(id)).toEqual([said("bad")]);
	});
});

describe("A row from before the change", () => {
	it("reads as a host-zone cron that runs once when missed, and sends as before", async () => {
		const id = await kit.finished();
		const due = hour(0);
		// Written with only what such a row had; the columns' defaults fill the rest.
		const { id: jobId } = await kit.job(id, "old", { nextAt: due, createdBy: "user" });

		expect(times((await kit.jobView(id, jobId)) as CronJob)).toEqual({
			schedule: "0 * * * *",
			recurrence: { type: "cron", expr: "0 * * * *", timezone: host },
			missedPolicy: "run_once",
			recurring: true,
			next: due.toISOString(),
			expires: null,
		});

		await kit.beat(id, later(due, 30 * MINUTE));

		expect((await kit.fires(id, jobId)).map(shape)).toEqual([record({ id: jobId, name: "old" }, due, "delivered")]);
		expect(await kit.prompts(id)).toEqual([said("old")]);
		expect((await kit.jobView(id, jobId))?.next).toBe(hour(1).toISOString());
	});
});
