// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
} from "@nestjs/common";
import {
	CRON_LIMIT_DEFAULTS,
	CRON_USER_QUIET_DAYS,
	type CronCreateInput,
	type CronJob,
	type CronLimits,
	type MessagePart,
	ThreadSettingsSchema,
} from "@prismalens/contracts";
import type { CronJob as CronJobRow } from "@prismalens/database";
import { commandLine } from "@prismalens/engine";
import { Logger } from "@prismalens/logger";
import * as clock from "../../core/clock.js";
import { PrismaService } from "../../core/prisma/prisma.service.js";
import {
	nextSlots,
	type Recurrence,
	recurrenceError,
} from "../schedules/recurrence.js";
import { lastPersonMessageAt, personSilent } from "../threads/person-clock.js";
import { isSettled } from "../threads/settled.js";
import { WakesService } from "../wakes/wakes.service.js";

const DAY_MS = 24 * 60 * 60_000;
/** Jobs come due on the same 30 s beat as wakes. */
const CRON_EVERY_MS = 30_000;
/** Fires checked when validating the gap between them. */
const GAP_SAMPLE = 60;

export type CronRefusal = {
	error: string;
	code: "limit_reached" | "invalid_input" | "disabled";
	next: string;
};

/** The host's own zone: a job's schedule reads as the user's wall clock. */
export function hostTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const recurrenceOf = (schedule: string): Recurrence => ({
	type: "cron",
	expr: schedule.trim(),
	timezone: hostTimeZone(),
});

/** Why a schedule cannot be a cron job, or null: five fields, fires at least `minGapMinutes` apart. */
export function cronScheduleError(
	schedule: string,
	now: Date,
	minGapMinutes: number = CRON_LIMIT_DEFAULTS.minGapMinutes,
): string | null {
	const r = recurrenceOf(schedule);
	const base = recurrenceError(r);
	if (base && !/minutes apart/.test(base)) return base;
	const slots = nextSlots(r, now, GAP_SAMPLE);
	if (!slots.length) return "This cron expression never runs.";
	for (let i = 1; i < slots.length; i++)
		if (
			(slots[i] as Date).getTime() - (slots[i - 1] as Date).getTime() <
			minGapMinutes * 60_000
		)
			return `Fires must be at least ${minGapMinutes} minutes apart.`;
	return null;
}

function nextFire(schedule: string, after: Date): Date | null {
	return nextSlots(recurrenceOf(schedule), after, 1)[0] ?? null;
}

export function cronView(row: CronJobRow): CronJob {
	return {
		id: row.id,
		name: row.name,
		schedule: row.schedule,
		prompt: row.prompt,
		recurring: row.recurring,
		next: row.nextAt?.toISOString() ?? null,
		expires: row.expiresAt?.toISOString() ?? null,
		pending: row.pendingSince !== null,
		lastFiredAt: row.lastFiredAt?.toISOString() ?? null,
		skipped: row.skipped,
		createdAt: row.createdAt.toISOString(),
	};
}

/** The text one fire delivers: its name, then the agent's own prompt. */
export const fireText = (job: Pick<CronJobRow, "name" | "prompt">) =>
	`Scheduled: ${job.name}\n${job.prompt}`;

/**
 * The due jobs one wake carries, oldest first. A slash command only runs as its exact text,
 * so a command job rides alone and the jobs after it wait for the next wake.
 */
export function batchOfJobs<
	J extends { prompt: string; pendingSince?: Date | null },
>(due: readonly J[]): J[] {
	// Jobs due at the same instant send their text first, so a command never holds back a fire.
	const at0 = (j: J) => j.pendingSince?.getTime() ?? 0;
	const command = (j: J) => Number(!!commandLine(j.prompt));
	const ordered = [...due].sort(
		(a, b) => at0(a) - at0(b) || (a.pendingSince ? command(a) - command(b) : 0),
	);
	const at = ordered.findIndex((j) => commandLine(j.prompt));
	return ordered.slice(0, at < 0 ? undefined : Math.max(at, 1));
}

interface CronWakeJob {
	id: string;
	since: string;
}

/**
 * A thread's cron jobs (#1024 surface F): a recurring prompt the agent set on its
 * own thread. A due job is marked pending; every pending job rides one `cron`
 * wake, which is sealed once sent. A job is cleared only once its wake is done.
 */
@Injectable()
export class CronService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger({ context: "Cron" });
	private timer: ReturnType<typeof setInterval> | undefined;
	private boot: ReturnType<typeof setTimeout> | undefined;
	private ticking: Promise<void> | null = null;

	constructor(
		private readonly prisma: PrismaService,
		private readonly wakes: WakesService,
	) {}

	onModuleInit(): void {
		// The first pass at boot turns fires missed while PrismaLens was off into one each.
		const run = () =>
			void this.tick().catch((e) =>
				this.logger.warn(`A cron pass failed: ${String(e)}`),
			);
		this.boot = clock.setTimeout(run, 1_000);
		this.boot.unref?.();
		this.timer = clock.setInterval(run, CRON_EVERY_MS);
		this.timer.unref?.();
	}

	/** The database closes after this, so a pass in flight ends first. */
	async onModuleDestroy(): Promise<void> {
		clock.clearTimeout(this.boot);
		clock.clearInterval(this.timer);
		await this.ticking?.catch(() => undefined);
	}

	async create(
		threadId: string,
		input: CronCreateInput,
		now: Date = clock.date(),
	): Promise<{ id: string; name: string; next: string } | CronRefusal> {
		const spoke = await lastPersonMessageAt(this.prisma, threadId);
		if (!spoke)
			return {
				error: "This thread is gone.",
				code: "invalid_input",
				next: "Finish without a cron job.",
			};
		if (personSilent(spoke, now))
			return {
				error: `The user has not written in this thread for ${CRON_USER_QUIET_DAYS} days.`,
				code: "disabled",
				next: "Ask the user to keep this running.",
			};
		const limits = await this.limits();
		// Worked out before the transaction, which holds the database's only write lock.
		const why = cronScheduleError(input.schedule, now, limits.minGapMinutes);
		const next = why ? null : nextFire(input.schedule, now);
		// Counted and written in one transaction, so two creates at the limit admit only one.
		return this.prisma.$transaction(async (tx) => {
			const count = await tx.cronJob.count({
				where: { investigationId: threadId },
			});
			if (count >= limits.jobs)
				return {
					error: `This thread already has ${limits.jobs} cron jobs, its limit.`,
					code: "limit_reached",
					next: "Delete one with `pl_cron_delete`.",
				};
			if (why)
				return {
					error: why,
					code: "invalid_input",
					next: `Pass five cron fields in the host's time zone, at least ${limits.minGapMinutes} minutes apart.`,
				};
			if (!next)
				return {
					error: "This cron expression never runs.",
					code: "invalid_input",
					next: "Pass a schedule that runs.",
				};
			const row = await tx.cronJob.create({
				data: {
					investigationId: threadId,
					name: input.name ?? input.prompt.slice(0, 40),
					schedule: input.schedule.trim(),
					prompt: input.prompt,
					recurring: input.recurring,
					nextAt: next,
					expiresAt: input.recurring
						? new Date(now.getTime() + limits.expiresDays * DAY_MS)
						: null,
				},
			});
			return { id: row.id, name: row.name, next: next.toISOString() };
		});
	}

	async list(threadId: string): Promise<CronJob[]> {
		const rows = await this.prisma.cronJob.findMany({
			where: { investigationId: threadId },
			orderBy: { createdAt: "asc" },
		});
		return rows.map(cronView);
	}

	async remove(threadId: string, jobId: string): Promise<boolean> {
		const { count } = await this.prisma.cronJob.deleteMany({
			where: { id: jobId, investigationId: threadId },
		});
		if (count) await this.sync(threadId, clock.date());
		return count > 0;
	}

	/** One pass: due jobs fire, then each thread's cron wake is brought up to date. */
	async tick(now: Date = clock.date()): Promise<void> {
		if (this.ticking) return;
		this.ticking = this.pass(now).finally(() => {
			this.ticking = null;
		});
		await this.ticking;
	}

	private async pass(now: Date): Promise<void> {
		const due = await this.prisma.cronJob.findMany({
			where: { nextAt: { lte: now } },
			include: {
				investigation: {
					select: {
						settledAt: true,
						lastActivityAt: true,
						updatedAt: true,
					},
				},
			},
		});
		const threads = new Set<string>();
		for (const job of due) {
			// A settled thread's jobs wait for its teardown, or for Undo.
			if (isSettled(job.investigation)) continue;
			await this.fire(job, now);
			threads.add(job.investigationId);
		}
		const pending = await this.prisma.cronJob.findMany({
			where: { OR: [{ pendingSince: { not: null } }, { nextAt: null }] },
			select: { investigationId: true },
			distinct: ["investigationId"],
		});
		for (const p of pending) threads.add(p.investigationId);
		for (const id of threads)
			await this.sync(id, now).catch((e: unknown) =>
				this.logger.warn(`Cron for ${id} waits: ${String(e)}`),
			);
	}

	/**
	 * One fire: the job goes pending, or, when its last fire is still pending, the
	 * fire is skipped and counted. Missed windows collapse into this one fire.
	 */
	private async fire(job: CronJobRow, now: Date): Promise<void> {
		// A fire stored past the expiry never happens: the job is retired, not fired.
		if (job.nextAt && job.expiresAt && job.nextAt > job.expiresAt) {
			await this.prisma.cronJob.updateMany({
				where: { id: job.id, nextAt: job.nextAt },
				data: { nextAt: null },
			});
			return;
		}
		let nextAt: Date | null = job.recurring
			? nextFire(job.schedule, now)
			: null;
		if (nextAt && job.expiresAt && nextAt > job.expiresAt) nextAt = null;
		await this.prisma.cronJob.updateMany({
			where: { id: job.id, nextAt: job.nextAt },
			data: job.pendingSince
				? { nextAt, skipped: { increment: 1 } }
				: { nextAt, pendingSince: now, lastFiredAt: now },
		});
	}

	/**
	 * Brings the thread's cron wake up to date: a done wake clears the jobs it carried,
	 * an unsent one carries every pending job once, and a sealed one waits.
	 */
	async sync(threadId: string, now: Date): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const wake = await this.wakes.latest(threadId, "cron", tx);
			if (wake?.state === "done")
				for (const j of (wake.payload.jobs ?? []) as CronWakeJob[])
					await tx.cronJob.updateMany({
						where: { id: j.id, pendingSince: new Date(j.since) },
						data: { pendingSince: null },
					});
			// A one-shot or expired job is gone once its last fire was delivered.
			await tx.cronJob.deleteMany({
				where: { investigationId: threadId, nextAt: null, pendingSince: null },
			});
			if (wake?.state === "pending" && wake.payload.sentTo !== undefined)
				return;
			const due = await tx.cronJob.findMany({
				where: { investigationId: threadId, pendingSince: { not: null } },
				orderBy: { pendingSince: "asc" },
			});
			const jobs = batchOfJobs<CronJobRow>(due);
			const carried: CronWakeJob[] = jobs.map((j) => ({
				id: j.id,
				since: (j.pendingSince as Date).toISOString(),
			}));
			const open = wake?.state === "pending" ? wake : null;
			const same =
				open &&
				JSON.stringify(open.payload.jobs ?? []) === JSON.stringify(carried);
			if (same) return;
			if (!jobs.length) {
				if (open)
					await tx.threadWake.updateMany({
						where: { id: open.id, state: "pending" },
						data: { state: "cancelled", doneAt: now },
					});
				return;
			}
			const parts = jobs.map(
				(j): MessagePart => ({
					origin: { kind: "schedule", id: j.id, name: j.name.slice(0, 200) },
					text: j.prompt,
				}),
			);
			await this.wakes.schedule(
				threadId,
				"cron",
				open?.at ?? now,
				parts.map((p) => p.text).join("\n\n"),
				{
					from: "cron",
					jobs: carried,
					units: jobs.length,
					parts,
					// The inbox line names each job; the agent is told by the message's own header.
					summary: jobs.map(fireText).join("\n\n"),
				},
				1,
				tx,
			);
		});
	}

	/** The cron limits from Settings (`threads.list` `cron`), each absent one at its default. */
	async limits(): Promise<CronLimits> {
		const row = await this.prisma.setting.findUnique({
			where: { key: "threads.list" },
		});
		let stored: unknown = null;
		try {
			stored = row ? JSON.parse(row.value) : null;
		} catch {}
		const cron = ThreadSettingsSchema.safeParse(stored).data?.cron;
		return { ...CRON_LIMIT_DEFAULTS, ...cron };
	}
}
