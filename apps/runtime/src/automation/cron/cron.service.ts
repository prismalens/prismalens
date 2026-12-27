// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Injectable,
	type OnModuleDestroy,
	type OnModuleInit,
	Optional,
} from "@nestjs/common";
import { ORPCError } from "@orpc/server";
import {
	CRON_DEFAULTS,
	type CronCreateInput,
	type CronFire,
	type CronFireOutcome,
	type CronFirePage,
	type CronJob,
	type CronSettings,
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
import { Logger } from "../../host/logger/index.js";
import type {
	CronFire as CronFireRow,
	CronJob as CronJobRow,
	Prisma,
} from "../../store/index.js";
import { PrismaService } from "../../store/prisma/prisma.service.js";
import { LIVE_SUB_STATES } from "../../threads/pr-subscriptions/ends.js";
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
import { SessionLifecycleService } from "../wakes/session-lifecycle.service.js";
import { OPEN_FIRES } from "../wakes/stop-pause.js";
import { type Wake, WakesService } from "../wakes/wakes.service.js";

const DAY_MS = 24 * 60 * 60_000;
/** The last millisecond of the year 9999, the latest the database stores. */
const LAST_TIME = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
/** Jobs come due on the same 30 s beat as wakes. */
const CRON_EVERY_MS = 30_000;
/** Due times counted in one missed range, so a long gap is not walked without end. */
const RANGE_BOUND = 10_000;

type Tx = Pick<
	PrismaService,
	"cronJob" | "cronFire" | "threadWake" | "prSubscription"
>;

export type CronRefusal = {
	error: string;
	code: "invalid_input";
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

/** Why a schedule cannot be a cron job, or null: five fields that name a time. */
export function cronScheduleError(schedule: string): string | null {
	return recurrenceError(hostCron(schedule));
}

const nextOf = (r: Recurrence | null, after: Date): Date | null =>
	(r && nextSlots(r, after, 1)[0]) ?? null;

type Ends = Pick<CronJobRow, "createdBy" | "recurring" | "expiresAt">;

/** When a job switches itself off: only an agent's recurring one does. */
const endsAt = (job: Ends): Date | null =>
	job.createdBy === "agent" && job.recurring ? job.expiresAt : null;

/** `days` after `now`, or the last date there is. */
const endAfter = (now: Date, days: number) =>
	new Date(Math.min(now.getTime() + days * DAY_MS, LAST_TIME));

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

/** A job whose thread is there; one that is gone, or waits for deletion, sends nothing. */
export const ATTACHED = {
	thread: { is: { deleteAt: null } },
} satisfies Prisma.CronJobWhereInput;

/** A job on a thread, as sending and recording need it. */
type Bound = CronJobRow & { threadId: string };

/** The fields a change may give; an absent one keeps its value. */
export type CronChanges = Omit<UpdateCronJob, "id" | "jobId">;

/** A change's times, read and checked before anything is written. */
function editOf(input: CronChanges, now: Date) {
	const { paused, schedule, recurrence = schedule, ...rest } = input;
	const columns = recurrence ? timesColumns(recurrence) : null;
	const times =
		recurrence &&
		(typeof recurrence === "string"
			? hostCron(recurrence)
			: toRecurrence(recurrence));
	const why = times && recurrenceError(times, now);
	if (why) throw new ORPCError("BAD_REQUEST", { message: why });
	return { paused, recurrence, columns, times, rest };
}

/** What a change writes on the job's row. */
function editData(
	job: CronJobRow,
	{ paused, recurrence, columns, times, rest }: ReturnType<typeof editOf>,
	now: Date,
	expiresDays: number,
): Prisma.CronJobUpdateInput {
	return {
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
							? { expiresAt: endAfter(now, expiresDays) }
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
						? { expiresAt: endAfter(now, expiresDays) }
						: {}),
				}
			: {}),
	};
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
	new ORPCError("BAD_REQUEST", { message: r.error });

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
@Injectable()
export class CronService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger({ context: "Cron" });
	private timer: ReturnType<typeof setInterval> | undefined;
	private boot: ReturnType<typeof setTimeout> | undefined;
	private ticking: Promise<void> | null = null;

	constructor(
		private readonly prisma: PrismaService,
		private readonly wakes: WakesService,
		@Optional() private readonly sessions?: SessionLifecycleService,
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
		input: NewJob,
		now: Date = clock.date(),
		createdBy: "agent" | "user" = "agent",
	): Promise<{ id: string; name: string; next: string } | CronRefusal> {
		const thread = await this.prisma.thread.findUnique({
			where: { id: threadId },
			select: { id: true },
		});
		if (!thread)
			return {
				error: "This thread is gone.",
				code: "invalid_input",
				next: "Finish without a cron job.",
			};
		const { times, recurring, columns } = newTimes(input);
		const why = recurrenceError(times, now);
		if (why)
			return {
				error: why,
				code: "invalid_input",
				next: "Pass five cron fields in the host's time zone.",
			};
		const next = nextOf(times, now);
		if (!next)
			return {
				error: "This cron expression never runs.",
				code: "invalid_input",
				next: "Pass a schedule that runs.",
			};
		const { expiresDays } = await this.settings();
		const row = await this.prisma.cronJob.create({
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
						? endAfter(now, expiresDays)
						: null,
			},
		});
		return { id: row.id, name: row.name, next: next.toISOString() };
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
		const { id: threadId, jobId, ...changes } = input;
		await this.job(threadId, jobId);
		const now = clock.date();
		const { expiresDays } = await this.settings();
		const edit = editOf(changes, now);
		const { paused } = edit;
		await this.prisma.$transaction(async (tx) => {
			let job = await tx.cronJob.findFirst({
				where: { id: jobId, threadId: threadId },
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
				job = await this.catchUp(tx, { ...job, threadId }, now);
				// What waited when the thread was stopped goes out with this job alone.
				await tx.cronFire.updateMany({
					where: { jobId, outcome: "held", heldBy: "stop" },
					data: { outcome: "waiting", heldBy: null },
				});
			}
			await tx.cronJob.update({
				where: { id: jobId },
				data: editData(job, edit, now, expiresDays),
			});
		});
		await this.sync(threadId, now);
		return cronView(await this.job(threadId, jobId));
	}

	/** A change to a job with no thread to send to: only its own row and waiting fires move. */
	async updateDetached(jobId: string, changes: CronChanges): Promise<void> {
		const now = clock.date();
		const { expiresDays } = await this.settings();
		const edit = editOf(changes, now);
		await this.prisma.$transaction(async (tx) => {
			const job = await tx.cronJob.findUniqueOrThrow({ where: { id: jobId } });
			if (edit.paused)
				await tx.cronFire.updateMany({
					where: { jobId, outcome: { in: OPEN_FIRES } },
					data: { outcome: "cancelled", heldBy: null },
				});
			await tx.cronJob.update({
				where: { id: jobId },
				data: {
					...editData(job, edit, now, expiresDays),
					...(edit.paused ? { pendingSince: null } : {}),
				},
			});
		});
	}

	async removeDetached(job: Pick<CronJobRow, "id" | "threadId">): Promise<void> {
		await this.prisma.cronJob.deleteMany({ where: { id: job.id } });
		if (job.threadId) await this.sync(job.threadId, clock.date());
	}

	/** Puts a job whose thread is gone on another, from its next time: none that passed is sent. */
	async move(job: CronJobRow, threadId: string): Promise<void> {
		const target = await this.prisma.thread.findFirst({
			where: { id: threadId, deleteAt: null },
			select: { id: true },
		});
		if (!target)
			throw new ORPCError("NOT_FOUND", { message: "That thread is gone." });
		await this.openThread(threadId);
		const now = clock.date();
		const times = timesOf(job);
		const next = times && nextOf(times, now);
		// With no time left it would be cleared as sent; the person gives it a new one first.
		if (times && !next)
			throw new ORPCError("BAD_REQUEST", {
				message: "Its time has passed. Give it a new time first.",
			});
		await this.prisma.$transaction(async (tx) => {
			await tx.cronFire.updateMany({
				where: { jobId: job.id, outcome: { in: OPEN_FIRES } },
				data: { outcome: "cancelled", heldBy: null },
			});
			await tx.cronJob.update({
				where: { id: job.id },
				data: {
					threadId,
					pendingSince: null,
					...(next ? { nextAt: next } : {}),
				},
			});
		});
		if (job.threadId) await this.sync(job.threadId, now);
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
			return this.record(
				tx,
				{ ...job, threadId },
				{ dueAt: now, runNow: true },
			);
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
				threadId: threadId,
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
				where: { threadId: threadId },
				orderBy: { createdAt: "asc" },
			}),
			this.prisma.threadWake.findMany({
				where: {
					threadId: threadId,
					state: "pending",
					kind: { in: ["agent", "pr_watch", "command"] },
				},
			}),
			this.prisma.prSubscription.findMany({
				where: {
					threadId: threadId,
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

	/** Brings back what a Stop held; a job the person paused stays paused. */
	async resumeStopped(threadId: string): Promise<{ resumed: number }> {
		const now = clock.date();
		const resumed = await this.prisma.$transaction(async (tx) => {
			const where = { threadId: threadId, stoppedAt: { not: null } };
			const jobs = await tx.cronJob.findMany({ where });
			for (const job of jobs)
				if (!job.pausedAt) await this.catchUp(tx, { ...job, threadId }, now);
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
				where: { threadId: threadId, outcome: "held", heldBy: "stop" },
				data: { outcome: "waiting", heldBy: null },
			});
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
	private async catchUp(tx: Tx, job: Bound, now: Date): Promise<Bound> {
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
		await tx.cronJob.update({
			where: { id: job.id },
			data: { nextAt: next },
		});
		return { ...job, nextAt: next };
	}

	/** Writes one fire record. */
	private async record(
		tx: Tx,
		job: Bound,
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
		return tx.cronFire.upsert({
			where: { jobId_dueAt: key },
			create: { ...key, ...data },
			update: data,
		});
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
			where: { id: jobId, threadId: threadId },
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
				...ATTACHED,
				threadId,
				nextAt: { lte: now },
				pendingSince: { not: null },
			},
			select: { threadId: true },
			distinct: ["threadId"],
		});
		// First, or a time that comes due as its last message ends counts as skipped.
		for (const { threadId: id } of waiting)
			if (id)
				await this.prisma.$transaction(async (tx) =>
					this.clearCarried(await this.wakes.latest(id, "cron", tx), tx),
				);
		const due = await this.prisma.cronJob.findMany({
			where: {
				...ATTACHED,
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
		for (const { thread, ...row } of due) {
			const id = row.threadId;
			if (!id || !thread) continue;
			// While a settle can be undone nothing fires; after that its schedules go on.
			if (isSettled(thread) && thread.teardownAt) continue;
			await this.fire(
				{ ...row, threadId: id },
				now,
				!isWorkflowTerminal(thread.status),
			);
			threads.add(id);
		}
		const pending = await this.prisma.cronJob.findMany({
			where: {
				...ATTACHED,
				threadId,
				OR: [{ pendingSince: { not: null } }, { nextAt: null }],
			},
			select: { threadId: true },
			distinct: ["threadId"],
		});
		for (const p of pending) if (p.threadId) threads.add(p.threadId);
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
		job: Bound,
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
				where: { threadId: threadId, pendingSince: { not: null } },
				select: { id: true },
			});
			await tx.cronFire.updateMany({
				where: {
					threadId: threadId,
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
			// Jobs due in one pass share their `pendingSince`.
			const pending = await tx.cronJob.findMany({
				where: {
					threadId: threadId,
					pendingSince: { not: null },
					stoppedAt: null,
				},
				orderBy: [{ pendingSince: "asc" }, { createdAt: "asc" }, { id: "asc" }],
			});
			const jobs = nextBatch(pending);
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

	/** The cron settings (`threads.list` `cron`), each absent one at its default. */
	async settings(): Promise<CronSettings> {
		const row = await this.prisma.setting.findUnique({
			where: { key: "threads.list" },
		});
		let stored: unknown = null;
		try {
			stored = row ? JSON.parse(row.value) : null;
		} catch {}
		const cron = ThreadSettingsSchema.safeParse(stored).data?.cron;
		return { ...CRON_DEFAULTS, ...cron };
	}
}
