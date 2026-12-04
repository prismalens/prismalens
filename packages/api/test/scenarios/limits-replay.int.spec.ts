// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The reference organizer's 13 days through the real admission paths (#1334 L10): `pl_cron_create`'s
 * and `pl_wakeup_schedule`'s services, the cron pass and the wake pass, on a faked `Date`.
 *
 * The thread and the person's messages go through the product's routes, run by the fake agent.
 * Scaled down: a wake's turn is stubbed at `resumeInvestigation` (admitting it ends the wake, as
 * the real admission does), since 1,500 agent runs would take far past the timeout. PR updates are
 * queued as `pr_status` wakes: 564 through intake need a host serving and a poll for each one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventually, ScenarioApp } from "./support/scenario-app.js";

vi.setConfig({ testTimeout: 375_000 }); // 3x the slowest, 125 s on a Windows laptop (#1154)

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

/** The minutes after `start`, up to the last step, that a schedule matches in the host's time zone. */
const fires = (start: number, matches: (at: Date) => boolean) =>
	Array.from({ length: (STEPS * STEP) / 60_000 }, (_, i) => new Date(start + (i + 1) * 60_000)).filter(matches)
		.length;

/** The thread's turn and its job have both ended. */
const settled = (id: string) =>
	eventually(
		async () => {
			const prisma = await pl.prisma();
			const job = await prisma.job.findUnique({ where: { investigationId: id }, select: { status: true } });
			const thread = await prisma.investigation.findUniqueOrThrow({ where: { id }, select: { status: true } });
			return [thread.status, job?.status ?? null];
		},
		([thread, job]) => thread === "completed" && job !== "pending" && job !== "running",
		"the person's turn to end",
		60_000,
	);

async function say(id: string, text: string) {
	// The socket kept alive over a long replay stretch is stale; a GET retries on it, a POST does not.
	await pl.api(`/investigations/${id}`);
	await pl.api(`/investigations/${id}/messages`, { method: "POST", body: { text, mode: "queue" } });
	await pl.tick();
	await settled(id);
}

describe("the reference schedule set over 13 days (#1334 L10)", () => {
	it("is never paused and never refused while the person writes weekly", async () => {
		// Imported here: app code read before `ScenarioApp` would open the real workspace.
		const { DispatchService } = await import("../../src/infrastructure/dispatch/dispatch.service.js");
		const { CronService } = await import("../../src/modules/cron/cron.service.js");
		const { ThreadWatchesService } = await import("../../src/modules/threads/thread-watches.service.js");
		const { SessionLifecycleService } = await import("../../src/modules/wakes/session-lifecycle.service.js");
		const { WakesService } = await import("../../src/modules/wakes/wakes.service.js");
		const prisma = await pl.prisma();
		const cron = pl.resolve<InstanceType<typeof CronService>>(CronService)!;
		const watches = pl.resolve<InstanceType<typeof ThreadWatchesService>>(ThreadWatchesService)!;
		const sessions = pl.resolve<InstanceType<typeof SessionLifecycleService>>(SessionLifecycleService)!;
		const wakes = pl.resolve<InstanceType<typeof WakesService>>(WakesService)!;
		cron.onModuleDestroy();
		const delivered: string[] = [];
		const dispatch = pl.resolve<InstanceType<typeof DispatchService>>(DispatchService)!;
		const admit = dispatch.resumeInvestigation.bind(dispatch);
		vi.spyOn(dispatch, "resumeInvestigation").mockImplementation((async (...args: Parameters<typeof admit>) => {
			const session = args[7] as { wakeId?: string; wakeDoneAt?: Date } | undefined;
			// A person's message takes the real admission and a real run.
			if (!session?.wakeId) return admit(...args);
			await prisma.threadWake.update({
				where: { id: session.wakeId },
				data: { state: "done", doneAt: session.wakeDoneAt },
			});
			delivered.push(String(args[1]));
			return true;
		}) as never);

		const start = Date.parse("2027-01-04T00:00:00.000Z");
		vi.useFakeTimers({ toFake: ["Date"], now: start });
		const { investigationId: id } = await pl.api<{ investigationId: string }>("/threads", {
			method: "POST",
			body: { subject: { kind: "none" }, text: "Run the organizer" },
		});
		await settled(id);
		await say(id, "Keep it running");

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
			if (day % 6 === 0 && day > 0 && (step - 1) % STEPS_PER_DAY === 0) await say(id, `Still here on day ${day}`);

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
		expect(delivered.length).toBe(count("pr_status", "done") + count("cron", "done") + count("agent", "done"));
		const fired = (prompt: string) => delivered.filter((t) => t.includes(`Scheduled: ${prompt}
${prompt}`)).length;
		expect([fired("Run the slot check"), fired("Sweep the open lanes"), fired("/compact")]).toEqual([
			fires(start, (t) => t.getMinutes() % 30 === 0),
			fires(start, (t) => t.getMinutes() === 10 && t.getHours() % 2 === 0),
			fires(start, (t) => t.getMinutes() === 0 && t.getHours() % 5 === 0),
		]);
		const last = await prisma.threadWake.findFirstOrThrow({
			where: { investigationId: id, kind: "agent", reason: { endsWith: `re-time ${ONE_SHOTS}` } },
		});
		expect(last.state).toBe("done");
		const jobs = await prisma.cronJob.findMany({ where: { investigationId: id }, orderBy: { createdAt: "asc" } });
		expect(jobs.map((j) => [j.prompt, j.skipped])).toEqual([
			["Run the slot check", 0],
			["Sweep the open lanes", 0],
			["/compact", 0],
		]);
	});
});
