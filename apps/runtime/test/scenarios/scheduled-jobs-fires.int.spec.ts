// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One record, one outcome, for every time a cron job comes due. */
import type { CronFirePage } from "@prismalens/wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	seedCronFires,
} from "./support/helpers-schedules.js";
import { eventually, ScenarioApp } from "./support/scenario-app.js";
import { DAY, holdAppLoops, hour, MINUTE, record, scheduledKit, shape } from "./support/scheduled.js";

vi.setConfig({ testTimeout: 60_000 });

const pl = new ScenarioApp();
const kit = scheduledKit(pl);

const harness = (name: string) => pl.api("/settings/harness", { method: "PATCH", body: { harness: name } });

beforeAll(async () => {
	await holdAppLoops();
	await pl.boot();
	await harness("claude-code");
}, 90_000);

afterAll(async () => {
	await pl.dispose();
});

const said = (name: string) => `[From the schedule "${name}", not the user]\nprompt of ${name}`;

describe("A fire's record", () => {
	it("is `delivered` when one job goes out alone", async () => {
		const id = await kit.finished();
		const due = new Date(Date.now() - 1000);
		const job = await kit.job(id, "alone", { nextAt: due });

		await kit.beat(id);

		expect((await kit.fires(id, job.id)).map(shape)).toEqual([record(job, due, "delivered")]);
		expect(await kit.prompts(id)).toEqual([said("alone")]);
	});

	it("is `merged` under one batchId when two jobs go out in one message", async () => {
		const id = await kit.finished();
		const early = new Date(Date.now() - 2000);
		const late = new Date(Date.now() - 1000);
		const a = await kit.job(id, "shrink", { nextAt: early });
		const b = await kit.job(id, "rates", { nextAt: late });

		await kit.beat(id);

		const [first] = await kit.fires(id, a.id);
		const [second] = await kit.fires(id, b.id);
		expect([first && shape(first), second && shape(second)]).toEqual([
			record(a, early, "merged"),
			record(b, late, "merged"),
		]);
		expect(typeof first?.batchId).toBe("string");
		expect(second?.batchId).toBe(first?.batchId);
		expect(await kit.prompts(id)).toEqual([`${said("shrink")}\n\n${said("rates")}`]);
	});

	it("goes out in the order the jobs came due, not the order they were made", async () => {
		const id = await kit.finished();
		const now = Date.now();
		await kit.job(id, "rates", { nextAt: new Date(now - 1000), createdAt: new Date(now - DAY) });
		await kit.job(id, "shrink", { nextAt: new Date(now - 2000), createdAt: new Date(now) });

		await kit.beat(id);

		expect(await kit.prompts(id)).toEqual([`${said("shrink")}\n\n${said("rates")}`]);
	});

	it("is `skipped_waiting` while the job's last fire still waits", async () => {
		const { id, askId } = await kit.held();
		const job = await kit.job(id, "hourly", { nextAt: hour(1) });

		await kit.tick(hour(1));
		await kit.tick(hour(2));
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, hour(2), "skipped_waiting"),
			record(job, hour(1), "waiting"),
		]);

		await kit.approve(id, askId);
		await kit.beat(id, hour(2));
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, hour(2), "skipped_waiting"),
			record(job, hour(1), "delivered"),
		]);
		expect(await kit.prompts(id)).toEqual([said("hourly")]);
	});

	it("is `skipped_busy` on a running thread with skipIfBusy, and the job without it waits for the turn's end", async () => {
		const { id, askId } = await kit.held();
		const skips = await kit.job(id, "skips", { nextAt: hour(1), skipIfBusy: true });
		const waits = await kit.job(id, "waits", { nextAt: hour(1) });

		await kit.tick(hour(1));

		expect((await kit.fires(id, skips.id)).map(shape)).toEqual([record(skips, hour(1), "skipped_busy")]);
		expect((await kit.fires(id, waits.id)).map(shape)).toEqual([record(waits, hour(1), "waiting")]);
		const view = await kit.jobView(id, skips.id);
		expect([view?.skipped, view?.pending, view?.next]).toEqual([1, false, hour(2).toISOString()]);

		await kit.approve(id, askId);
		await kit.beat(id, hour(1));
		expect((await kit.fires(id, waits.id)).map(shape)).toEqual([record(waits, hour(1), "delivered")]);
		expect((await kit.fires(id, skips.id)).map(shape)).toEqual([record(skips, hour(1), "skipped_busy")]);
		expect(await kit.prompts(id)).toEqual([said("waits")]);
	});

	it("after downtime is one `missed` range for all but the last time, which fires normally", async () => {
		const id = await kit.finished();
		const job = await kit.job(id, "hourly", { nextAt: hour(-3) });

		await kit.beat(id, new Date(hour(0).getTime() + 5 * MINUTE));

		expect((await kit.fires(id, job.id)).map(shape)).toEqual([
			record(job, hour(0), "delivered"),
			record(job, hour(-3), "missed", { lastDueAt: hour(-1).toISOString(), count: 3 }),
		]);
		expect(await kit.prompts(id)).toEqual([said("hourly")]);
	});

	it("is `held` by the provider under its limit; a job deleted meanwhile is `cancelled` and left out of the message", async () => {
		await harness("auto");
		const id = await pl.startChat("BooksSlow fake-session:limit-codex", "auto");
		await pl.stopRecorded(id);
		await harness("claude-code");
		const due = new Date(Date.now() - 1000);
		const gone = await kit.job(id, "gone", { nextAt: due });
		// One-shot: the beat far past the reset would otherwise bring every later due time with it.
		const kept = await kit.job(id, "kept", { nextAt: due, recurring: false });

		await kit.beat(id);
		expect((await kit.fires(id, gone.id)).map(shape)).toEqual([record(gone, due, "held", { heldBy: "provider" })]);
		expect((await kit.fires(id, kept.id)).map(shape)).toEqual([record(kept, due, "held", { heldBy: "provider" })]);
		expect((await kit.send("DELETE", `/threads/${id}/cron/${gone.id}`)).status).toBe(200);
		expect((await kit.fires(id, gone.id)).map(shape)).toEqual([record(gone, due, "cancelled")]);

		// The fixture's limit resets on 2099-01-01 15:45 local.
		const reset = new Date(2099, 0, 1, 15, 48);
		await eventually(
			async () => {
				await kit.beat(id, reset);
				return kit.fires(id, kept.id);
			},
			(f) => f[0]?.outcome === "delivered",
			"the held fire to be delivered",
			30_000,
		);
		expect((await kit.fires(id, gone.id)).map(shape)).toEqual([record(gone, due, "cancelled")]);
		const sent = (await kit.events(id)).flatMap((e) =>
			e.kind === "operator_message" && e.origin?.kind === "schedule"
				? [{ text: e.text, delivered: e.delivered, origin: e.origin }]
				: [],
		);
		expect(sent).toEqual([
			{ text: "prompt of kept", delivered: true, origin: { kind: "schedule", id: kept.id, name: "kept" } },
		]);
	});
});

describe("Fire history", () => {
	async function old(threadId: string, job: { id: string; name: string }, count: number) {
		const base = Date.now() - 30 * DAY;
		const at = (i: number) => new Date(base + i * MINUTE);
		await seedCronFires(
			pl,
			Array.from({ length: count }, (_, i) => ({
				threadId,
				jobId: job.id,
				jobName: job.name,
				dueAt: at(i),
				lastDueAt: at(i),
				createdAt: at(i),
				outcome: "delivered",
			})),
		);
		return Array.from({ length: count }, (_, i) => at(i).toISOString());
	}

	it("keeps the last 100 of a job and pages them once each, newest first", async () => {
		const id = await kit.finished();
		const due = new Date(Date.now() - 1000);
		const job = await kit.job(id, "full", { nextAt: due });
		const other = await kit.job(id, "other");
		const times = await old(id, job, 100);
		await old(id, other, 1);

		await kit.beat(id);

		const pages: CronFirePage[] = [];
		let cursor: string | null = null;
		do {
			const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
			const page: CronFirePage = await kit.call<CronFirePage>("GET", `/threads/${id}/cron/${job.id}/fires?limit=40${query}`);
			pages.push(page);
			cursor = page.nextCursor;
		} while (cursor && pages.length < 5);

		expect(pages.map((p) => p.fires.length)).toEqual([40, 40, 20]);
		expect(pages.flatMap((p) => p.fires.map((f) => f.dueAt))).toEqual([due.toISOString(), ...times.slice(1).reverse()]);
		expect((await kit.fires(id, other.id)).length).toBe(1);
	});

	it("stays readable after a one-shot job is gone", async () => {
		const id = await kit.finished();
		const due = new Date(Date.now() - 1000);
		const job = await kit.job(id, "once", { nextAt: due, recurring: false });

		await kit.beat(id);

		expect(await kit.jobs(id)).toEqual([]);
		expect((await kit.fires(id, job.id)).map(shape)).toEqual([record(job, due, "delivered")]);
	});
});
