// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The reference organizer's 13 days through the real admission paths (#1334 L10): `pl_cron_create`'s
 * and `pl_wakeup_schedule`'s services, the cron pass and the wake pass, on a faked `Date`.
 *
 * Scaled down: the agent's turn is stubbed at `resumeInvestigation` (admitting it ends the wake,
 * as the real admission does), PR updates are queued as `pr_status` wakes with no GitHub behind
 * them, and thread messages are left out.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 270_000 }); // 3x the slowest, 83 s on a Windows laptop (#1154)

const pl = new ScenarioApp();
const STEP = 30 * 60_000;
const STEPS_PER_DAY = 48;
const DAYS = 13;
const STEPS = DAYS * STEPS_PER_DAY;
const ONE_SHOTS = 202;
const PEAK_DAY = 6;
const PR_UPDATES_ON_PEAK = 180;
const PR_UPDATES_PER_DAY = 32;

beforeAll(async () => {
	await pl.boot();
}, 60_000);

afterAll(async () => {
	vi.useRealTimers();
	await pl.dispose();
});

/** How many of `total`, spread evenly over `steps`, land on step `i`. */
const share = (i: number, total: number, steps: number) =>
	Math.floor(((i + 1) * total) / steps) - Math.floor((i * total) / steps);

describe("the reference schedule set over 13 days (#1334 L10)", () => {
	it("is never paused and never refused while the person writes weekly", async () => {
		// Imported here: app code read before `ScenarioApp` would open the real workspace.
		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { InvestigationsService } = await import("../../src/modules/investigations/investigations.service.js");
		const { ThreadWatchesService } = await import("../../src/modules/threads/thread-watches.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");
		const { WakesService } = await import("../../src/modules/wakes/wakes.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<InstanceType<typeof CronService>>(CronService)!;
		const watches = pl.resolve<InstanceType<typeof ThreadWatchesService>>(ThreadWatchesService)!;
		const sessions = pl.resolve<InstanceType<typeof SessionLifecycleService>>(SessionLifecycleService)!;
		const wakes = pl.resolve<InstanceType<typeof WakesService>>(WakesService)!;
		const person = pl.resolve<InstanceType<typeof InvestigationsService>>(InvestigationsService)!;
		cron.onModuleDestroy();
		let turns = 0;
		vi.spyOn(pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!, "resumeInvestigation").mockImplementation((async (
			...args: unknown[]
		) => {
			const session = args[7] as { wakeId: string; wakeDoneAt: Date };
			await prisma.threadWake.update({
				where: { id: session.wakeId },
				data: { state: "done", doneAt: session.wakeDoneAt },
			});
			turns += 1;
			return {};
		}) as never);

		const start = Date.parse("2027-01-04T00:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"], now: start });
		const id = randomUUID();
		await prisma.investigation.create({
			data: { id, kind: "chat", status: "completed", harness: "claude-code", title: "organizer", lastTurnOutcome: "answered" },
		});
		await person.personSpoke(id);

		const refusals: unknown[] = [];
		for (const [schedule, prompt] of [
			["*/30 * * * *", "Run the slot check"],
			["10 */2 * * *", "Sweep the open lanes"],
			["0 */5 * * *", "/compact"],
		] as const) {
			const made = await cron.create(id, { schedule, prompt, recurring: true });
			if ("error" in made) refusals.push(made);
		}
		expect(refusals).toEqual([]);

		let prUpdates = 0;
		let retimes = 0;
		for (let step = 1; step <= STEPS; step++) {
			vi.setSystemTime(start + step * STEP);
			const day = Math.floor((step - 1) / STEPS_PER_DAY);
			// The person writes on day 0, 6 and 12: never more than 7 days apart.
			if (day % 6 === 0 && day > 0 && (step - 1) % STEPS_PER_DAY === 0) await person.personSpoke(id);

			for (let n = share(step - 1, ONE_SHOTS, STEPS); n > 0; n--) {
				const answer = await watches.wakeup(id, 5400, `re-time ${++retimes}`);
				if ("error" in answer) refusals.push(answer);
			}
			const today = day === PEAK_DAY ? PR_UPDATES_ON_PEAK : PR_UPDATES_PER_DAY;
			for (let n = share((step - 1) % STEPS_PER_DAY, today, STEPS_PER_DAY); n > 0; n--) {
				// A second apart: the latest wake of a kind is told by its creation time.
				vi.setSystemTime(Date.now() + 1000);
				await wakes.schedule(id, "pr_status", new Date(), `PR update ${++prUpdates}`, { units: 1 });
				await sessions.process(new Date());
			}
			await cron.tick(new Date());
			await sessions.process(new Date());
			// The loop's next pass: a delivered fire clears its job before the next slot.
			await cron.tick(new Date());
		}
		// The last one-shot comes due.
		vi.setSystemTime(start + STEPS * STEP + 2 * 5400_000);
		await sessions.process(new Date());
		await cron.tick(new Date(start + STEPS * STEP));

		expect(refusals).toEqual([]);
		expect([retimes, prUpdates]).toEqual([202, 564]);
		const row = await prisma.investigation.findUniqueOrThrow({ where: { id } });
		expect(row.autoPause).toBeNull();
		expect(
			await prisma.investigationEvent.count({
				where: { investigationId: id, event: { contains: '"kind":"auto_paused"' } },
			}),
		).toBe(0);

		const states = await prisma.threadWake.groupBy({
			by: ["kind", "state"],
			where: { investigationId: id },
			_count: true,
		});
		const count = (kind: string, state: string) =>
			states.find((s) => s.kind === kind && s.state === state)?._count ?? 0;
		expect([count("pr_status", "done"), count("pr_status", "pending"), count("pr_status", "skipped")]).toEqual([564, 0, 0]);
		expect([count("cron", "pending"), count("cron", "skipped"), count("agent", "skipped")]).toEqual([0, 0, 0]);
		// Every 30-minute slot of the 13 days had its own turn.
		expect(count("cron", "done")).toBe(STEPS);
		expect(count("agent", "done") + count("agent", "cancelled")).toBe(ONE_SHOTS);
		expect(turns).toBe(count("pr_status", "done") + count("cron", "done") + count("agent", "done"));
		const jobs = await prisma.cronJob.findMany({ where: { investigationId: id }, orderBy: { createdAt: "asc" } });
		expect(jobs.map((j) => [j.prompt, j.skipped])).toEqual([
			["Run the slot check", 0],
			["Sweep the open lanes", 0],
			["/compact", 0],
		]);
	});
});
