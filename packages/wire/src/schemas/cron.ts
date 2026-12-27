// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * A thread's cron jobs (#1024 surface F): a recurring prompt the agent set on
 * its own thread with `pl_cron_create`. Unlike a Schedule, a fire messages this
 * thread instead of starting a new run.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import { dayHasZone, historyQuery, OlderMessagesSchema } from "./history.js";
import {
	MissedPolicySchema,
	RecurrenceSchema,
	ScheduleAccessSchema,
	ScheduleFaultSchema,
	ScheduleSchema,
} from "./schedule.js";

export const CronCreateInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Five-field cron in the host's local time zone. */
		schedule: z.string().trim().min(1),
		prompt: z.string().trim().min(1),
		name: z.string().trim().min(1).optional(),
		recurring: z.boolean().default(true),
		/** Drops a fire that comes due while the thread is running, instead of queueing it. */
		skipIfBusy: z.boolean().optional(),
	}),
);
export type CronCreateInput = z.infer<typeof CronCreateInputSchema>;

/** Why a job is off: a Stop, until Resume or its own switch; or the person's switch. */
export const CronPauseSchema = z.enum(["stopped", "paused"]);
export type CronPause = z.infer<typeof CronPauseSchema>;

export const CronJobSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		/** Five cron fields; words for an interval or one time, which cron can't say. */
		schedule: z.string(),
		/** When it sends. Null: the stored times can't be read, so nothing is sent until they are set again. */
		recurrence: RecurrenceSchema.nullable(),
		missedPolicy: MissedPolicySchema,
		prompt: z.string(),
		recurring: z.boolean(),
		createdBy: z.enum(["agent", "user"]),
		skipIfBusy: z.boolean(),
		/** `stopped`: a Stop paused it, until Resume or its switch. `paused`: the person switched it off. */
		paused: CronPauseSchema.nullable(),
		/** The next fire; null once a one-shot job has fired, or while paused. */
		next: DateStringSchema.nullable(),
		/** null for a one-shot job. */
		expires: DateStringSchema.nullable(),
		/** A fire is waiting for the thread's next pause or resume. */
		pending: z.boolean(),
		lastFiredAt: DateStringSchema.nullable(),
		/** Fires skipped because the previous one still waited, or the thread was busy. */
		skipped: z.number().int().nonnegative(),
		createdAt: DateStringSchema,
	}),
);
export type CronJob = z.infer<typeof CronJobSchema>;

/** A schedule that messages one existing thread, with that thread. */
export const ThreadScheduleSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		job: CronJobSchema,
		/** "Every weekday at 09:00"; null when its times can't be read. */
		description: z.string().nullable(),
		/** Null while its thread is gone, which `fault` says. */
		threadId: z.string().nullable(),
		title: z.string().nullable(),
		repositoryId: z.string().nullable(),
		repositoryName: z.string().nullable(),
		fault: ScheduleFaultSchema.nullable(),
	}),
);
export type ThreadSchedule = z.infer<typeof ThreadScheduleSchema>;

/** `GET /schedules`: those that start a new thread each time, and those of every thread. */
export const ScheduleListResponseSchema = /* @__PURE__ */ lazySchema(() =>
	ScheduleAccessSchema.extend({
		schedules: z.array(ScheduleSchema),
		inThreads: z.array(ThreadScheduleSchema),
	}),
);

/** `GET /threads/{id}/cron`: the thread's Scheduled section. */
export const ThreadCronSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		jobs: z.array(CronJobSchema),
	}),
);
export type ThreadCron = z.infer<typeof ThreadCronSchema>;

export const DeleteCronJobSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		jobId: z.string().min(1).max(100),
	}),
);

/** `POST /threads/{id}/cron`: its times as `recurrence`, or as five cron fields in the host's zone. */
export const CreateCronJobSchema = /* @__PURE__ */ lazySchema(() =>
	CronCreateInputSchema.extend({
		id: z.string().uuid(),
		schedule: z.string().trim().min(1).optional(),
		recurrence: RecurrenceSchema.optional(),
		missedPolicy: MissedPolicySchema.optional(),
	}).refine((j) => !j.schedule !== !j.recurrence, {
		message: "Pass either schedule or recurrence.",
	}),
);
export type CreateCronJob = z.infer<typeof CreateCronJobSchema>;

/** `PATCH /threads/{id}/cron/{jobId}`: an absent field keeps its value. */
export const UpdateCronJobSchema = /* @__PURE__ */ lazySchema(() =>
	DeleteCronJobSchema.extend({
		schedule: z.string().trim().min(1).optional(),
		/** Takes the place of `schedule` when both are given. */
		recurrence: RecurrenceSchema.optional(),
		missedPolicy: MissedPolicySchema.optional(),
		prompt: z.string().trim().min(1).optional(),
		name: z.string().trim().min(1).optional(),
		skipIfBusy: z.boolean().optional(),
		/** The job's switch; `false` also lifts a Stop's pause, for this job alone. */
		paused: z.boolean().optional(),
	}),
);
export type UpdateCronJob = z.infer<typeof UpdateCronJobSchema>;

/** A schedule of `inThreads` by its own id, for one whose thread is gone. */
export const ThreadScheduleIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		jobId: z.string().min(1).max(100),
	}),
);

/** `PATCH /schedules/in-threads/{jobId}/thread`. */
export const MoveThreadScheduleSchema = /* @__PURE__ */ lazySchema(() =>
	ThreadScheduleIdSchema.extend({
		threadId: z.string().min(1).max(100),
	}),
);

/** `PATCH /schedules/in-threads/{jobId}`: as a thread's own change route takes it. */
export const UpdateThreadScheduleSchema = /* @__PURE__ */ lazySchema(() =>
	UpdateCronJobSchema.omit({ id: true }),
);

/**
 * What became of one fire. `waiting` and `held` can still change; the rest are final.
 * - `merged`: delivered in one message with other jobs; `batchId` names it.
 * - `skipped_waiting`: the job's previous fire had not gone out yet.
 * - `skipped_busy`: the thread was running and the job skips when busy.
 * - `missed`: came due while PrismaLens was off or the job was paused; one record per range.
 * - `held`: waits on `heldBy`.
 * - `cancelled`: the job was deleted, paused or settled before the fire went out.
 */
export const CronFireOutcomeSchema = z.enum([
	"waiting",
	"delivered",
	"merged",
	"skipped_waiting",
	"skipped_busy",
	"missed",
	"held",
	"cancelled",
]);
export type CronFireOutcome = z.infer<typeof CronFireOutcomeSchema>;

export const CronFireSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		jobId: z.string(),
		jobName: z.string(),
		/** When it came due; the first time of a missed range. */
		dueAt: DateStringSchema,
		/** The last time of a missed range, else `dueAt`. */
		lastDueAt: DateStringSchema,
		/** Times the record covers: 1, or a missed range's count. */
		count: z.number().int().positive(),
		outcome: CronFireOutcomeSchema,
		heldBy: z.enum(["provider", "stop"]).nullable(),
		/** The message that carried it; records of one batch share it. */
		batchId: z.string().nullable(),
		/** The person asked for it with Run now. */
		runNow: z.boolean(),
	}),
);
export type CronFire = z.infer<typeof CronFireSchema>;

/** `GET /threads/{id}/cron/{jobId}/fires`: newest first, readable after the job is gone. */
export const ListCronFiresSchema = /* @__PURE__ */ lazySchema(() =>
	DeleteCronJobSchema.extend({
		cursor: z.string().max(100).optional(),
		limit: z.coerce.number().int().min(1).max(100).default(20),
	}),
);
export const CronFirePageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		fires: z.array(CronFireSchema),
		nextCursor: z.string().nullable(),
	}),
);
export type CronFirePage = z.infer<typeof CronFirePageSchema>;

/** `GET /threads/{id}/cron/{jobId}/messages`. */
export const ListCronMessagesSchema = /* @__PURE__ */ lazySchema(() =>
	ListCronFiresSchema.extend(historyQuery()).refine(dayHasZone, {
		message: "A day needs its time zone.",
	}),
);

/** One message a schedule sent that still exists; a deleted thread or message is in no list. */
export const ScheduleMessageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		threadId: z.string(),
		/** The thread's title, for a schedule that starts a new one each time. */
		title: z.string().nullable(),
		/** The message's place in its thread; null while it waits to be sent, or when it opened the thread. */
		key: z.string().nullable(),
		at: DateStringSchema,
		/** The first line of the last thing the agent wrote before the next message. */
		reply: z.string().nullable(),
	}),
);
export type ScheduleMessage = z.infer<typeof ScheduleMessageSchema>;

/** Newest first. */
export const ScheduleMessagePageSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		messages: z.array(ScheduleMessageSchema),
		nextCursor: z.string().nullable(),
		/** What the newest page leaves out; only with `tz` and neither `day` nor `cursor`. */
		older: OlderMessagesSchema.nullable(),
	}),
);
export type ScheduleMessagePage = z.infer<typeof ScheduleMessagePageSchema>;

/** One thing that will start a turn on the thread by itself. */
export const ScheduledItemSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		z.object({ type: z.literal("cron"), job: CronJobSchema }),
		z.object({
			type: z.literal("wake"),
			id: z.string(),
			at: DateStringSchema,
			/** What the agent will be told. */
			reason: z.string(),
			paused: z.boolean(),
		}),
		z.object({
			type: z.literal("pr"),
			subscriptionId: z.string(),
			prId: z.string(),
			url: z.string(),
			createdBy: z.enum(["agent", "user", "auto"]),
			lastDeliveredAt: DateStringSchema.nullable(),
			paused: z.boolean(),
		}),
	]),
);
export type ScheduledItem = z.infer<typeof ScheduledItemSchema>;

/** `GET /threads/{id}/scheduled`: soonest first; then what waits on a pull request, then paused. */
export const ThreadScheduledSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		items: z.array(ScheduledItemSchema),
		/** Items a Stop paused, which Resume brings back. */
		stopped: z.number().int().nonnegative(),
	}),
);
export type ThreadScheduled = z.infer<typeof ThreadScheduledSchema>;
