// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import {
	CRON_FIRES_KEPT,
	CRON_LIMIT_DEFAULTS,
	CRON_USER_QUIET_DAYS,
	type CronCreateInput,
	type CronFire,
	type CronFireOutcome,
	type CronFirePage,
	type CronJob,
	type CronLimits,
	isWorkflowTerminal,
	type MessagePart,
	type MissedPolicy,
	type RecurrenceInput,
	RecurrenceSchema,
	type ScheduledItem,
	type ThreadScheduled,
	ThreadSettingsSchema,
	type UpdateCronJob,
} from "@prismalens/wire";
import { commandOf } from "../../agents/engine/index.js";
import * as clock from "../../host/clock.js";
import { every } from "../../host/lifetime.js";
import { Logger } from "../../host/logger/index.js";
import type {
	CronFire as CronFireRow,
	CronJob as CronJobRow,
} from "../../store/index.js";
import type { PrismaService } from "../../store/prisma/prisma.service.js";
import {
	lastPersonMessageAt,
	personSilent,
} from "../../threads/person-clock.js";
import { LIVE_SUB_STATES } from "../../threads/pr-subscriptions/ends.js";
import { endEmptyHold } from "../../threads/queue/thread-queue.js";
import { isSettled } from "../../threads/settled.js";
import { ON_TIME_MS } from "../schedules/decide.js";
import {
	nextSlots,
	type Recurrence,
	readRecurrence,
	recurrenceError,
	toRecurrence,
} from "../schedules/recurrence.js";
import { describeRecurrence } from "../schedules/schedule-text.js";
import type { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { forgetStop, OPEN_FIRES } from "../wakes/stop-pause.js";
import type { Wake, WakesService } from "../wakes/wakes.service.js";

const DAY_MS = 24 * 60 * 60_000;
/** Jobs come due on the same 30 s beat as wakes. */
const CRON_EVERY_MS = 30_000;
/** Due times counted in one range: 30 days of a job every 5 minutes, and some. */
const RANGE_BOUND = 10_000;

type Tx = Pick<
	PrismaService,
	"cronJob" | "cronFire" | "threadWake" | "prSubscription"
>;

export type CronRefusal = {
	error: string;
	code: "limit_reached" | "invalid_input" | "disabled";
	next: string;
};

/** The host's own zone: a job's schedule reads as the user's wall clock. */
export function hostTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const hostCron = (schedule: string) => ({
	type: "cron" as const,
	expr: schedule.trim(),
	timezone: hostTimeZone(),
});

type Times = Pick<CronJobRow, "schedule" | "recurrence">;

/** When a job sends; null when its stored times can't be read, and then it sends nothing. */
const timesOf = (job: Times): Recurrence | null =>
	(job.recurrence ?? null) === null
		? hostCron(job.schedule)
		: readRecurrence(job.recurrence as string);

/** The columns for times given as a recurrence, or as five cron fields in the host's zone. */
const timesColumns = (r: RecurrenceInput | string) =>
	typeof r === "string"
		? { schedule: r.trim(), recurrence: null }
		: {
				schedule:
					r.type === "cron" ? r.expr : describeRecurrence(toRecurrence(r)),
				recurrence: JSON.stringify(r),
			};

/** Why a schedule cannot be a cron job, or null: five fields, fires at least `minGapMinutes` apart. */
export function cronScheduleError(
	schedule: string,
	now: Date,
	minGapMinutes: number = CRON_LIMIT_DEFAULTS.minGapMinutes,
): string | null {
	return recurrenceError(hostCron(schedule), now, minGapMinutes);
}

const nextOf = (r: Recurrence | null, after: Date): Date | null =>
	(r && nextSlots(r, after, 1)[0]) ?? null;

type Ends = Pick<CronJobRow, "createdBy" | "recurring" | "expiresAt">;

/** When a job switches itself off: only an agent's recurring one does. */
const endsAt = (job: Ends): Date | null =>
	job.createdBy === "agent" && job.recurring ? job.expiresAt : null;

/** A job's due times from `first` to `now`, none past its end, and the next one after them. */
function dueRange(
	job: Ends,
	r: Recurrence,
	first: Date,
	now: Date,
): { last: Date; before: Date | null; count: number; next: Date | null } {
	if (!job.recurring)
		return { last: first, before: null, count: 1, next: null };
	const ends = endsAt(job);
	const inTime = (d: Date | undefined) => (d && !(ends && d > ends) ? d : null);
	let last = first;
	let before: Date | null = null;
	let count = 1;
	let next = inTime(nextSlots(r, first, 1)[0]);
	while (next && next <= now && count < RANGE_BOUND) {
		before = last;
		last = next;
		count++;
		next = inTime(nextSlots(r, last, 1)[0]);
	}
	if (next && next <= now) next = inTime(nextSlots(r, now, 1)[0]);
	return { last, before, count, next };
}

export function fireView(row: CronFireRow): CronFire {
	return {
		id: row.id,
		jobId: row.jobId,
		jobName: row.jobName,
		dueAt: row.dueAt.toISOString(),
		lastDueAt: row.lastDueAt.toISOString(),
		count: row.count,
		outcome: row.outcome as CronFireOutcome,
		heldBy: row.heldBy as CronFire["heldBy"],
		batchId: row.wakeId,
		runNow: row.runNow,
	};
}

export function cronView(row: CronJobRow): CronJob {
	const paused = row.pausedAt ? "paused" : row.stoppedAt ? "stopped" : null;
	const times = timesOf(row);
	return {
		id: row.id,
		name: row.name,
		schedule: row.schedule,
		recurrence:
			times &&
			((row.recurrence ?? null) === null
				? hostCron(row.schedule)
				: RecurrenceSchema.parse(JSON.parse(row.recurrence as string))),
		missedPolicy: row.missedPolicy === "skip" ? "skip" : "run_once",
		prompt: row.prompt,
		recurring: row.recurring,
		createdBy: row.createdBy === "user" ? "user" : "agent",
		skipIfBusy: row.skipIfBusy,
		paused,
		next: paused || !times ? null : (row.nextAt?.toISOString() ?? null),
		expires: endsAt(row)?.toISOString() ?? null,
		pending: row.pendingSince !== null,
		lastFiredAt: row.lastFiredAt?.toISOString() ?? null,
		skipped: row.skipped,
		createdAt: row.createdAt.toISOString(),
	};
}

/** When a job sends, in words; null when its stored times can't be read. */
export const timesText = (job: Times): string | null => {
	const times = timesOf(job);
	return times && describeRecurrence(times);
};

const ended = (job: Ends, at: Date): boolean => {
	const ends = endsAt(job);
	return !!ends && at > ends;
};

/** The text one fire delivers: its name, then the agent's own prompt. */
export const fireText = (job: Pick<CronJobRow, "name" | "prompt">) =>
	`Scheduled: ${job.name}\n${job.prompt}`;

const refusal = (r: CronRefusal) =>
	new ORPCError(r.code === "invalid_input" ? "BAD_REQUEST" : "CONFLICT", {
		message: r.error,
	});

/** A job to add: its times as a recurrence, or as five cron fields in the host's zone. */
type NewJob = Omit<CronCreateInput, "schedule"> & {
	schedule?: string;
	recurrence?: RecurrenceInput;
	missedPolicy?: MissedPolicy;
};

function newTimes(input: NewJob) {
	const { recurrence, schedule = "" } = input;
	return recurrence
		? {
				times: toRecurrence(recurrence),
				recurring: recurrence.type !== "once",
				columns: timesColumns(recurrence),
			}
		: {
				times: hostCron(schedule),
				recurring: input.recurring,
				columns: timesColumns(schedule),
			};
}

export interface CronWakeJob {
	id: string;
	since: string;
}

const partOf = (j: CronJobRow): MessagePart => ({
	origin: { kind: "schedule", id: j.id, name: j.name.slice(0, 200) },
	text: j.prompt,
});

/** Jobs due in one pass share their `pendingSince`, so the time each fire was due orders them. */
function inDueOrder(
	waiting: readonly CronJobRow[],
	dueOf: ReadonlyMap<string, number>,
): CronJobRow[] {
	const since = (j: CronJobRow) => j.pendingSince?.getTime() ?? 0;
	const due = (j: CronJobRow) => dueOf.get(j.id) ?? since(j);
	return [...waiting].sort((a, b) => since(a) - since(b) || due(a) - due(b));
}

/** The jobs the next wake carries: those before the first slash command, or that command alone. */
function nextBatch(pending: readonly CronJobRow[]): readonly CronJobRow[] {
	const command = pending.findIndex((j) => commandOf(partOf(j)));
	return command < 0 ? pending : pending.slice(0, Math.max(command, 1));
}

/**
 * A thread's cron jobs (#1024 surface F): a recurring prompt the agent set on its
 * own thread. A due job is marked pending and rides one `cron` wake at a time, sealed
 * once sent; a slash command rides alone, since an agent runs one only as a whole message.
 * A job is cleared only once its wake is done.
 */
export class CronService {
	private readonly logger = new Logger({ context: "Cron" });
	private ticking: Promise<void> | null = null;

	constructor(
		private readonly prisma: PrismaService,
		private readonly wakes: WakesService,
		private readonly sessions?: SessionLifecycleService,
	) {}

	/** The first pass, a second after the start, turns fires missed while PrismaLens was off into one each. */
	readonly lifetime = every(
		CRON_EVERY_MS,
		() => this.tick(),
		(e) => this.logger.warn(`A cron pass failed: ${String(e)}`),
		{ first: 1_000 },
	);

	async create(
		threadId: string,
		input: NewJob,
		now: Date = clock.date(),
		createdBy: "agent" | "user" = "agent",
	): Promise<{ id: string; name: string; next: string } | CronRefusal> {
		const spoke = await lastPersonMessageAt(this.prisma, threadId);
		if (!spoke)
			return {
				error: "This thread is gone.",
				code: "invalid_input",
				next: "Finish without a cron job.",
			};
		if (createdBy === "agent" && personSilent(spoke, now))
			return {
				error: `The user has not written in this thread for ${CRON_USER_QUIET_DAYS} days.`,
				code: "disabled",
				next: "Ask the user to keep this running.",
			};
		const limits = await this.limits();
		// Worked out before the transaction, which holds the database's only write lock.
		const { times, recurring, columns } = newTimes(input);
		const why = recurrenceError(times, now, limits.minGapMinutes);
		const next = why ? null : nextOf(times, now);
		// Counted and written in one transaction, so two creates at the limit admit only one.
		return this.prisma.$transaction(async (tx) => {
			const count = await tx.cronJob.count({
				where: { threadId: threadId },
			});
			if (count >= limits.jobs)
				return {
					error: `This thread already has ${limits.jobs} ${limits.jobs === 1 ? "schedule" : "schedules"}, its limit.`,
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
					threadId: threadId,
					name: input.name ?? input.prompt.slice(0, 40),
					...columns,
					missedPolicy: input.missedPolicy ?? "run_once",
					prompt: input.prompt,
					recurring,
					skipIfBusy: input.skipIfBusy ?? false,
					createdBy,
					nextAt: next,
					expiresAt:
						recurring && createdBy === "agent"
							? new Date(now.getTime() + limits.expiresDays * DAY_MS)
							: null,
				},
			});
			return { id: row.id, name: row.name, next: next.toISOString() };
		});
	}

	async list(threadId: string): Promise<CronJob[]> {
		const rows = await this.prisma.cronJob.findMany({
			where: { threadId: threadId },
			orderBy: { createdAt: "asc" },
		});
		return rows.map(cronView);
	}

	async remove(threadId: string, jobId: string): Promise<boolean> {
		const { count } = await this.prisma.cronJob.deleteMany({
			where: { id: jobId, threadId: threadId },
		});
		if (count) await this.sync(threadId, clock.date());
		return count > 0;
	}

	/** The person's own job: a silent or settled thread takes one too. */
	async createForUser(threadId: string, input: NewJob): Promise<CronJob> {
		await this.openThread(threadId);
		const made = await this.create(threadId, input, clock.date(), "user");
		if ("error" in made) throw refusal(made);
		return cronView(await this.job(threadId, made.id));
	}

	/** Changes only the fields given. */
	async update(input: UpdateCronJob): Promise<CronJob> {
		const {
			id: threadId,
			jobId,
			paused,
			schedule,
			recurrence = schedule,
			...rest
		} = input;
		await this.job(threadId, jobId);
		const now = clock.date();
		const limits = await this.limits();
		const columns = recurrence ? timesColumns(recurrence) : null;
		const times =
			recurrence &&
			(typeof recurrence === "string"
				? hostCron(recurrence)
				: toRecurrence(recurrence));
		const why = times && recurrenceError(times, now, limits.minGapMinutes);
		if (why) throw new ORPCError("BAD_REQUEST", { message: why });
		await this.prisma.$transaction(async (tx) => {
			let job = await tx.cronJob.findFirst({
				where: { id: jobId, threadId },
			});
			if (!job) return;
			if (paused === true && !job.pausedAt) {
				// A fire already on its way to the agent is let go; one still waiting is not.
				const sent = await this.sentJobs(tx, threadId);
				if (job.pendingSince && !sent.has(jobId)) {
					await tx.cronFire.updateMany({
						where: { jobId, outcome: { in: OPEN_FIRES } },
						data: { outcome: "cancelled", heldBy: null },
					});
					await tx.cronJob.update({
						where: { id: jobId },
						data: { pendingSince: null },
					});
				}
			}
			if (paused === false && (job.pausedAt || job.stoppedAt)) {
				job = await this.catchUp(tx, job, now);
				// What waited when the thread was stopped goes out with this job alone.
				await tx.cronFire.updateMany({
					where: { jobId, outcome: "held", heldBy: "stop" },
					data: { outcome: "waiting", heldBy: null },
				});
				// A Stop's hold on an empty queue would keep this job's message from going.
				await endEmptyHold(tx, threadId);
			}
			await tx.cronJob.update({
				where: { id: jobId },
				data: {
					...rest,
					...(paused === undefined
						? {}
						: paused
							? { pausedAt: job.pausedAt ?? now }
							: {
									pausedAt: null,
									stoppedAt: null,
									// Switched on again after its end, it gets a whole new term.
									...(ended(job, now)
										? {
												expiresAt: new Date(
													now.getTime() + limits.expiresDays * DAY_MS,
												),
											}
										: {}),
								}),
					...(times &&
					columns &&
					(columns.schedule !== job.schedule ||
						columns.recurrence !== job.recurrence)
						? {
								...columns,
								nextAt: nextOf(times, now),
								// A job given its times as cron fields keeps saying whether it repeats.
								...(typeof recurrence === "string"
									? {}
									: { recurring: times.type !== "once" }),
								// An agent's one-time job made to repeat gets the term its other jobs have.
								...(typeof recurrence !== "string" &&
								times.type !== "once" &&
								job.createdBy === "agent" &&
								!job.expiresAt
									? {
											expiresAt: new Date(
												now.getTime() + limits.expiresDays * DAY_MS,
											),
										}
									: {}),
							}
						: {}),
				},
			});
		});
		await this.sync(threadId, now);
		return cronView(await this.job(threadId, jobId));
	}

	/** One extra fire now, whether or not the job is paused; its own times stay. */
	async runNow(threadId: string, jobId: string): Promise<CronFire> {
		await this.openThread(threadId);
		await this.job(threadId, jobId);
		const now = clock.date();
		const row = await this.prisma.$transaction(async (tx) => {
			const { count } = await tx.cronJob.updateMany({
				where: { id: jobId, pendingSince: null, stoppedAt: null },
				data: { pendingSince: now, lastFiredAt: now },
			});
			if (!count) return null;
			const job = await tx.cronJob.findUniqueOrThrow({ where: { id: jobId } });
			return this.record(tx, job, { dueAt: now, runNow: true });
		});
		if (!row) {
			const { stoppedAt } = await this.job(threadId, jobId);
			throw new ORPCError("CONFLICT", {
				message: stoppedAt
					? "Stop paused this thread's schedules. Resume them first."
					: "Its last message is still waiting to be sent.",
			});
		}
		await this.sync(threadId, now);
		await this.send(threadId);
		return fireView(
			await this.prisma.cronFire.findUniqueOrThrow({ where: { id: row.id } }),
		);
	}

	/** A job's last fires, newest first; still readable once the job is gone. */
	async fires(
		threadId: string,
		jobId: string,
		limit: number,
		cursor?: string,
	): Promise<CronFirePage> {
		const before = cursor ? new Date(cursor) : null;
		if (before && Number.isNaN(before.getTime()))
			throw new ORPCError("BAD_REQUEST", { message: "Not a page cursor." });
		const rows = await this.prisma.cronFire.findMany({
			where: {
				threadId,
				jobId,
				...(before ? { dueAt: { lt: before } } : {}),
			},
			orderBy: { dueAt: "desc" },
			take: limit + 1,
		});
		const page = rows.slice(0, limit);
		return {
			fires: page.map(fireView),
			nextCursor:
				rows.length > limit
					? (page[page.length - 1]?.dueAt.toISOString() ?? null)
					: null,
		};
	}

	/** Everything that will start a turn on the thread by itself, soonest first. */
	async scheduled(threadId: string): Promise<ThreadScheduled> {
		const [jobs, wakes, subs] = await Promise.all([
			this.prisma.cronJob.findMany({
				where: { threadId },
				orderBy: { createdAt: "asc" },
			}),
			this.prisma.threadWake.findMany({
				where: {
					threadId,
					state: "pending",
					kind: { in: ["agent", "pr_watch"] },
				},
			}),
			this.prisma.prSubscription.findMany({
				where: {
					threadId,
					state: { in: [...LIVE_SUB_STATES] },
				},
				orderBy: { createdAt: "asc" },
			}),
		]);
		const rows: { item: ScheduledItem; at: Date | null; paused: boolean }[] = [
			...jobs.map((j) => ({
				item: { type: "cron" as const, job: cronView(j) },
				at: j.pendingSince ?? j.nextAt,
				paused: !!(j.stoppedAt ?? j.pausedAt),
			})),
			...wakes.map((w) => ({
				item: {
					type: "wake" as const,
					id: w.id,
					at: w.at.toISOString(),
					reason: w.reason,
					paused: !!w.stoppedAt,
				},
				at: w.at,
				paused: !!w.stoppedAt,
			})),
			...subs.map((s) => ({
				item: {
					type: "pr" as const,
					subscriptionId: s.id,
					prId: s.prId,
					url: s.url,
					createdBy: s.createdBy as "agent" | "user" | "auto",
					lastDeliveredAt: s.lastDeliveredAt?.toISOString() ?? null,
					paused: !!s.stoppedAt,
				},
				at: null,
				paused: !!s.stoppedAt,
			})),
		];
		const time = (r: { at: Date | null }) =>
			r.at?.getTime() ?? Number.POSITIVE_INFINITY;
		// Two events have no time: Infinity - Infinity is NaN, so compare, never subtract.
		rows.sort((a, b) =>
			a.paused !== b.paused
				? Number(a.paused) - Number(b.paused)
				: time(a) === time(b)
					? 0
					: time(a) < time(b)
						? -1
						: 1,
		);
		return {
			items: rows.map((r) => r.item),
			stopped: [...jobs.filter((j) => !j.pausedAt), ...wakes, ...subs].filter(
				(r) => r.stoppedAt,
			).length,
		};
	}

	/** Resume: brings back what a Stop held; a job the person paused stays paused. */
	async resumeStopped(threadId: string): Promise<{ resumed: number }> {
		forgetStop(threadId);
		const now = clock.date();
		const resumed = await this.prisma.$transaction(async (tx) => {
			const where = { threadId, stoppedAt: { not: null } };
			const jobs = await tx.cronJob.findMany({ where });
			for (const job of jobs)
				if (!job.pausedAt) await this.catchUp(tx, job, now);
			// One the person paused too stays paused, so it isn't back.
			const back = jobs.filter((j) => !j.pausedAt).length;
			await tx.cronJob.updateMany({
				where,
				data: { stoppedAt: null },
			});
			const subs = await tx.prSubscription.updateMany({
				where: { ...where, state: { in: [...LIVE_SUB_STATES] } },
				data: { stoppedAt: null },
			});
			const wakes = await tx.threadWake.updateMany({
				where: { ...where, state: "pending" },
				data: { stoppedAt: null },
			});
			await tx.cronFire.updateMany({
				where: { threadId, outcome: "held", heldBy: "stop" },
				data: { outcome: "waiting", heldBy: null },
			});
			// A Stop's hold on an empty queue would keep what comes back from going.
			await endEmptyHold(tx, threadId);
			return back + subs.count + wakes.count;
		});
		if (resumed) {
			// A one-shot that came due meanwhile fires here, to share the message with what waited.
			await this.pass(now, threadId);
			await this.send(threadId);
		}
		return { resumed };
	}

	/** Times that passed while a recurring job was paused are recorded as one missed range; a one-shot still goes, once. */
	private async catchUp(
		tx: Tx,
		job: CronJobRow,
		now: Date,
	): Promise<CronJobRow> {
		const times = timesOf(job);
		if (!times || !job.recurring || !job.nextAt || job.nextAt > now) return job;
		// What an ended job did not send was never due.
		const range = ended(job, job.nextAt)
			? null
			: dueRange(job, times, job.nextAt, now);
		const next = range?.next ?? nextOf(times, now);
		if (range)
			await this.record(tx, job, {
				dueAt: job.nextAt,
				lastDueAt: range.last,
				count: range.count,
				outcome: "missed",
			});
		return tx.cronJob.update({
			where: { id: job.id },
			data: { nextAt: next },
		});
	}

	/** Writes one fire record and drops the job's oldest past the limit. */
	private async record(
		tx: Tx,
		job: CronJobRow,
		fire: {
			dueAt: Date;
			lastDueAt?: Date;
			count?: number;
			outcome?: CronFireOutcome;
			runNow?: boolean;
		},
	): Promise<CronFireRow> {
		const data = {
			threadId: job.threadId,
			jobName: job.name,
			lastDueAt: fire.lastDueAt ?? fire.dueAt,
			count: fire.count ?? 1,
			outcome: fire.outcome ?? "waiting",
			heldBy: null,
			wakeId: null,
			runNow: fire.runNow ?? false,
		};
		const key = { jobId: job.id, dueAt: fire.dueAt };
		// An edited schedule can bring a recorded time round again: the newer fire is the one that counts.
		const row = await tx.cronFire.upsert({
			where: { jobId_dueAt: key },
			create: { ...key, ...data },
			update: data,
		});
		const [oldest] = await tx.cronFire.findMany({
			where: { jobId: job.id },
			orderBy: { dueAt: "desc" },
			skip: CRON_FIRES_KEPT,
			take: 1,
			select: { dueAt: true },
		});
		if (oldest)
			await tx.cronFire.deleteMany({
				where: { jobId: job.id, dueAt: { lte: oldest.dueAt } },
			});
		return row;
	}

	/** The jobs whose fires the thread's cron wake already handed over. */
	private async sentJobs(tx: Tx, threadId: string): Promise<Set<string>> {
		const wake = await this.wakes.latest(threadId, "cron", tx);
		if (wake?.state !== "pending" || wake.payload.sentTo === undefined)
			return new Set();
		return new Set(
			((wake.payload.jobs ?? []) as CronWakeJob[]).map((j) => j.id),
		);
	}

	/** The person asked just now, so their fire doesn't wait for the next beat. */
	private async send(threadId: string): Promise<void> {
		await this.sessions
			?.fireCron(threadId)
			.catch((e: unknown) =>
				this.logger.warn(`Cron for ${threadId} waits: ${String(e)}`),
			);
	}

	private async job(threadId: string, jobId: string): Promise<CronJobRow> {
		const row = await this.prisma.cronJob.findFirst({
			where: { id: jobId, threadId },
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", {
				message: "That schedule is gone.",
			});
		return row;
	}

	private async openThread(threadId: string): Promise<void> {
		const row = await this.prisma.thread.findUnique({
			where: { id: threadId },
			select: {
				settledAt: true,
				lastActivityAt: true,
				updatedAt: true,
				teardownAt: true,
			},
		});
		if (!row)
			throw new ORPCError("NOT_FOUND", { message: "That thread is gone." });
		if (isSettled(row) && row.teardownAt)
			throw new ORPCError("CONFLICT", {
				message: "This thread is being settled. Try again in a few seconds.",
			});
	}

	/** One pass: due jobs fire, then each thread's cron wake is brought up to date. */
	async tick(now: Date = clock.date()): Promise<void> {
		if (this.ticking) return;
		this.ticking = this.pass(now).finally(() => {
			this.ticking = null;
		});
		await this.ticking;
	}

	/** Settles once no pass is in flight, whether or not the last one worked. */
	async idle(): Promise<void> {
		await this.ticking?.catch(() => undefined);
	}

	/** A wake that is over clears the jobs it carried, and says how their fires ended. */
	private async clearCarried(
		wake: Wake | null,
		tx: Pick<PrismaService, "cronJob" | "cronFire">,
	): Promise<void> {
		const batch = (wake?.payload.jobs ?? []) as CronWakeJob[];
		// The person removed its message, so its jobs are not sent again; any other skip keeps them.
		const removed =
			wake?.state === "skipped" && wake.payload.skipped === "removed";
		if (wake?.state === "done" || removed)
			for (const j of batch) {
				await tx.cronJob.updateMany({
					where: { id: j.id, pendingSince: new Date(j.since) },
					data: { pendingSince: null },
				});
				await tx.cronFire.updateMany({
					where: {
						jobId: j.id,
						outcome: { in: OPEN_FIRES },
						// A later fire of the same job is not in this message.
						dueAt: { lte: new Date(j.since) },
					},
					data: {
						outcome: removed
							? "cancelled"
							: batch.length > 1
								? "merged"
								: "delivered",
						heldBy: null,
						wakeId: wake.id,
					},
				});
			}
	}

	private async pass(now: Date, threadId?: string): Promise<void> {
		const waiting = await this.prisma.cronJob.findMany({
			where: {
				threadId,
				nextAt: { lte: now },
				pendingSince: { not: null },
			},
			select: { threadId: true },
			distinct: ["threadId"],
		});
		// First, or a time that comes due as its last message ends counts as skipped.
		for (const w of waiting)
			await this.prisma.$transaction(async (tx) =>
				this.clearCarried(await this.wakes.latest(w.threadId, "cron", tx), tx),
			);
		const due = await this.prisma.cronJob.findMany({
			where: {
				threadId,
				nextAt: { lte: now },
				pausedAt: null,
				stoppedAt: null,
			},
			include: {
				thread: {
					select: {
						status: true,
						settledAt: true,
						lastActivityAt: true,
						updatedAt: true,
						teardownAt: true,
					},
				},
			},
		});
		const threads = new Set<string>();
		for (const job of due) {
			// While a settle can be undone nothing fires; after that its schedules go on.
			if (isSettled(job.thread) && job.thread.teardownAt) continue;
			await this.fire(job, now, !isWorkflowTerminal(job.thread.status));
			threads.add(job.threadId);
		}
		const pending = await this.prisma.cronJob.findMany({
			where: {
				threadId,
				OR: [{ pendingSince: { not: null } }, { nextAt: null }],
			},
			select: { threadId: true },
			distinct: ["threadId"],
		});
		for (const p of pending) threads.add(p.threadId);
		for (const id of threads)
			await this.sync(id, now).catch((e: unknown) =>
				this.logger.warn(`Cron for ${id} waits: ${String(e)}`),
			);
	}

	/**
	 * One fire: the job goes pending, or, when its last fire is still pending, the
	 * fire is skipped and counted. Missed windows collapse into this one fire, and are
	 * recorded as one range.
	 */
	private async fire(
		job: CronJobRow,
		now: Date,
		running: boolean,
	): Promise<void> {
		const times = timesOf(job);
		// Its times can't be read: it holds, and says so, until they are set again.
		if (!job.nextAt || !times) return;
		const due = job.nextAt;
		// An agent's job past its end switches off and stays, for the person to switch on again.
		const off = { nextAt: nextOf(times, now), pausedAt: now };
		if (ended(job, due)) {
			await this.prisma.cronJob.updateMany({
				where: { id: job.id, nextAt: job.nextAt, pausedAt: null },
				data: off,
			});
			return;
		}
		const range = dueRange(job, times, due, now);
		const after = job.recurring && !range.next ? off : { nextAt: range.next };
		const late = now.getTime() - range.last.getTime() > ON_TIME_MS;
		const missed = late && job.missedPolicy === "skip";
		const skipped: CronFireOutcome | null = job.pendingSince
			? "skipped_waiting"
			: job.skipIfBusy && running
				? "skipped_busy"
				: null;
		await this.prisma.$transaction(async (tx) => {
			const { count } = await tx.cronJob.updateMany({
				// Also a Stop, a pause or a Run now that landed since the job was read.
				where: {
					id: job.id,
					nextAt: due,
					pausedAt: null,
					stoppedAt: null,
					pendingSince: job.pendingSince,
				},
				data: missed
					? after
					: skipped
						? { ...after, skipped: { increment: 1 } }
						: { ...after, pendingSince: now, lastFiredAt: now },
			});
			if (!count) return;
			if (missed) {
				await this.record(tx, job, {
					dueAt: due,
					lastDueAt: range.last,
					count: range.count,
					outcome: "missed",
				});
				return;
			}
			if (range.before)
				await this.record(tx, job, {
					dueAt: due,
					lastDueAt: range.before,
					count: range.count - 1,
					outcome: "missed",
				});
			await this.record(tx, job, {
				dueAt: range.last,
				...(skipped ? { outcome: skipped } : {}),
			});
		});
	}

	/**
	 * Brings the thread's cron wake up to date: a finished wake clears the jobs it carried,
	 * an unsent one carries the next batch of pending jobs, and a sealed one waits.
	 */
	async sync(threadId: string, now: Date): Promise<void> {
		await this.prisma.$transaction(async (tx) => {
			const wake = await this.wakes.latest(threadId, "cron", tx);
			const batch = (wake?.payload.jobs ?? []) as CronWakeJob[];
			await this.clearCarried(wake, tx);
			// A one-shot job is gone once its fire was delivered.
			await tx.cronJob.deleteMany({
				where: { threadId: threadId, nextAt: null, pendingSince: null },
			});
			const sent =
				wake?.state === "pending" && wake.payload.sentTo !== undefined;
			// A fire whose job is gone goes out only inside a message already sent.
			const left = await tx.cronJob.findMany({
				where: { threadId, pendingSince: { not: null } },
				select: { id: true },
			});
			await tx.cronFire.updateMany({
				where: {
					threadId,
					outcome: { in: OPEN_FIRES },
					jobId: {
						notIn: [
							...left.map((j) => j.id),
							...(sent ? batch.map((j) => j.id) : []),
						],
					},
				},
				data: { outcome: "cancelled", heldBy: null },
			});
			if (sent) return;
			const waiting = await tx.cronJob.findMany({
				where: {
					threadId,
					pendingSince: { not: null },
					stoppedAt: null,
				},
				orderBy: [{ pendingSince: "asc" }, { createdAt: "asc" }, { id: "asc" }],
			});
			const openFires = await tx.cronFire.findMany({
				where: { threadId, outcome: { in: OPEN_FIRES } },
				orderBy: { dueAt: "desc" },
				select: { jobId: true, dueAt: true },
			});
			const dueOf = new Map<string, number>(
				openFires.map((f) => [f.jobId, f.dueAt.getTime()]),
			);
			const jobs = nextBatch(inDueOrder(waiting, dueOf));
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
			const parts = jobs.map(partOf);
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
