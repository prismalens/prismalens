// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { PR_WATCH_EVERY_MS } from "@prismalens/wire";
import { vi } from "vitest";
import type { FakeCodeHost } from "../../../src/threads/code-hosts/__fixtures__/fake-code-host.js";
import { onlyWhenAsked } from "./held-loops.js";
import type { ScenarioApp } from "./scenario-app.js";

/** Something the test does at `at`: a person's message, an agent's tool call. */
export interface ReplayAction {
	at: number;
	run: () => Promise<void>;
}

/**
 * Days of a running PrismaLens on a fake `Date`. It takes the product's loops over from their timers and runs
 * the same loops itself (`SchedulesService.kick`, `CronService.tick`, `PrSubscriptionsService.tick`),
 * jumping the clock to the next instant anything is due: a cron fire, a wake, a host event at
 * the next 2-minute poll, or an action. Every admitted turn runs on the fake agent to its end
 * before time moves, so only the turns cost real time.
 */
export class Replay {
	/** Passes that started at least one turn. */
	turns = 0;
	private now: number;
	private loops!: {
		schedules: { kick(now?: Date): Promise<void> };
		cron: { tick(now?: Date): Promise<void>; idle(): Promise<void> };
		prs: { tick(now?: Date): Promise<void> };
	};

	constructor(
		private readonly pl: ScenarioApp,
		private readonly host: FakeCodeHost,
		readonly start: number,
	) {
		this.now = start;
	}

	/** Fakes `Date` at `start` and takes the loops over from their timers. */
	async begin(): Promise<void> {
		const { SchedulesService } = await import(
			"../../../src/automation/schedules/schedules.service.js"
		);
		const { CronService } = await import(
			"../../../src/automation/cron/cron.service.js"
		);
		const { PrSubscriptionsService } = await import(
			"../../../src/threads/pr-subscriptions/pr-subscriptions.service.js"
		);
		const get = <T>(token: unknown): T => {
			const s = this.pl.resolve<T>(token);
			if (!s) throw new Error(`the app has no ${String(token)}`);
			return s;
		};
		this.loops = {
			schedules: get(SchedulesService),
			cron: get(CronService),
			prs: get(PrSubscriptionsService),
		};
		const { schedules, cron, prs } = this.loops;
		onlyWhenAsked(schedules, "kick");
		onlyWhenAsked(cron, "tick");
		onlyWhenAsked(prs, "tick");
		// Each waits for the pass of its own that is under way.
		await cron.idle();
		await schedules.kick(new Date());
		vi.useFakeTimers({ toFake: ["Date"], now: this.start });
	}

	get at(): number {
		return this.now;
	}

	/** Runs the loops at every due instant up to `end`, doing `actions` at their times. */
	async until(
		end: number,
		actions: ReplayAction[],
		threads: string[],
	): Promise<void> {
		const queue = [...actions].sort((a, b) => a.at - b.at);
		for (;;) {
			const next = Math.min(
				queue[0]?.at ?? Number.POSITIVE_INFINITY,
				await this.nextDue(threads),
			);
			if (next > end) break;
			this.now = Math.max(this.now, next);
			vi.setSystemTime(this.now);
			while (queue.length && queue[0].at <= this.now) {
				await (queue.shift() as ReplayAction).run();
				await this.idle(threads);
			}
			await this.pass(threads);
		}
		this.now = end;
		vi.setSystemTime(end);
	}

	/**
	 * The loops at the current instant until two passes in a row start no turn: a wake handed
	 * to a live run closes on the pass after it, and only then does cron clear its fire.
	 */
	async pass(threads: string[]): Promise<void> {
		for (let quiet = 0; quiet < 2; ) {
			const at = new Date(this.now);
			this.host.advance(this.now);
			await this.loops.prs.tick(at);
			await this.loops.cron.tick(at);
			await this.loops.schedules.kick(at);
			if (!(await this.busy(threads))) {
				quiet++;
				continue;
			}
			quiet = 0;
			this.turns++;
			await this.idle(threads);
		}
	}

	/** The soonest instant a loop has work: a wake, a cron fire, or a host event's poll. */
	private async nextDue(threads: string[]): Promise<number> {
		const prisma = await this.pl.prisma();
		const [wake, cron] = await Promise.all([
			prisma.threadWake.findFirst({
				where: {
					threadId: { in: threads },
					state: "pending",
					at: { gt: new Date(this.now) },
				},
				orderBy: { at: "asc" },
				select: { at: true },
			}),
			prisma.cronJob.findFirst({
				where: {
					threadId: { in: threads },
					nextAt: { gt: new Date(this.now) },
				},
				orderBy: { nextAt: "asc" },
				select: { nextAt: true },
			}),
		]);
		const hostAt = this.host.nextAt();
		const poll =
			hostAt === null || hostAt <= this.now
				? Number.POSITIVE_INFINITY
				: this.start +
					Math.ceil((hostAt - this.start) / PR_WATCH_EVERY_MS) *
						PR_WATCH_EVERY_MS;
		// A wake still pending past its time had its pass; the next instant tries it again.
		const due = (d: Date | null | undefined) =>
			d?.getTime() ?? Number.POSITIVE_INFINITY;
		return Math.min(due(wake?.at), due(cron?.nextAt), poll);
	}

	private async busy(threads: string[]): Promise<boolean> {
		const prisma = await this.pl.prisma();
		const live = await prisma.job.count({
			where: {
				threadId: { in: threads },
				status: { in: ["pending", "running"] },
			},
		});
		return live > 0;
	}

	/** Every thread's turn and job have ended; real time, since the fake agent runs for real. */
	async idle(threads: string[], timeoutMs = 60_000): Promise<void> {
		const prisma = await this.pl.prisma();
		const deadline = performance.now() + timeoutMs;
		while (performance.now() < deadline) {
			const [running, jobs] = await Promise.all([
				prisma.thread.count({
					where: {
						id: { in: threads },
						status: { in: ["pending", "queued", "running"] },
					},
				}),
				prisma.job.count({
					where: {
						threadId: { in: threads },
						status: { in: ["pending", "running"] },
					},
				}),
			]);
			if (running === 0 && jobs === 0) return;
			await new Promise((r) => setTimeout(r, 5));
		}
		throw new Error(
			`a turn on ${threads.join(", ")} did not end within ${timeoutMs} ms`,
		);
	}
}
