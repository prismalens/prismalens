// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Scheduled tasks (#979): work the host runs on a schedule. Every device reads; only the host writes.
 */
import { HARNESS_IDS } from "@prismalens/config/harness";
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { AgentInstanceIdSchema } from "./agent-instance.js";
import { DateStringSchema } from "./common.js";
import { AccessLevelSchema } from "./settings.js";

export const RecurrenceSchema = /* @__PURE__ */ lazySchema(() =>
	z.discriminatedUnion("type", [
		z.object({
			type: z.literal("cron"),
			expr: z.string().trim().min(9).max(120),
			/** IANA name; the host's own zone unless the operator picked another. */
			timezone: z.string().min(1).max(64),
		}),
		z.object({
			type: z.literal("interval"),
			everyMinutes: z.number().int().min(5).max(10_080),
			anchorAt: DateStringSchema,
		}),
		/** One time, then the schedule is finished. */
		z.object({ type: z.literal("once"), at: DateStringSchema }),
	]),
);
export type RecurrenceInput = z.infer<typeof RecurrenceSchema>;

/** Fixed: one minute and hour, so a repeated autumn hour runs once. Repeating: lists, ranges, steps. */
export const RecurrenceShapeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["fixed", "repeating", "interval", "once"]),
);

export const MissedPolicySchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["run_once", "skip"]),
);
export type MissedPolicy = z.infer<typeof MissedPolicySchema>;

export const TICK_OUTCOMES = [
	"started",
	"late_started",
	"run_now",
	"skipped_overlap",
	"skipped_agent_not_ready",
	"skipped_bindings_changed",
	"missed_asleep",
	"missed_off",
	"missed_late",
	"expired_host_busy",
] as const;
export const TickOutcomeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(TICK_OUTCOMES),
);
export type TickOutcome = z.infer<typeof TickOutcomeSchema>;

/** What became of the run a tick started, so the list can say "Nothing wrong found" or "Failed". */
export const TickRunSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		status: z.enum(["pending", "running", "completed", "failed", "cancelled"]),
		summary: z.string().nullable(),
		error: z.string().nullable(),
		startedAt: DateStringSchema.nullable(),
		completedAt: DateStringSchema.nullable(),
		/** The run's thread finished after it was last opened (#1101 category 22). */
		unseen: z.boolean().optional(),
		/** It waits on its agent's usage limit; `resetsAt` null when the agent gave no time. */
		limit: z
			.object({ resetsAt: DateStringSchema.nullable() })
			.nullable()
			.optional(),
	}),
);

export const ScheduleTickSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		scheduledFor: DateStringSchema,
		decidedAt: DateStringSchema,
		outcome: TickOutcomeSchema,
		reason: z.string().nullable(),
		missedCount: z.number().int(),
		missedOverflow: z.boolean(),
		run: TickRunSchema.nullable(),
	}),
);
export type ScheduleTick = z.infer<typeof ScheduleTickSchema>;

/**
 * When a run nobody watches asks (#1020): `decide` refuses the ask at once and the run goes on;
 * `wait` keeps it waiting in its thread, notifies, and lapses after ASK_TIMEOUT_MS.
 */
export const WHEN_ASKS = ["decide", "wait"] as const;
export const WhenAsksSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(WHEN_ASKS),
);
export type WhenAsks = z.infer<typeof WhenAsksSchema>;

/**
 * An ask a person answered "Always allow" on, matched exactly on the schedule's next runs: its
 * kind and the hash of what it does (the engine's `askIdentity`), never its title (#1020).
 */
export const AllowedAskSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		kind: z.string().max(64).nullable(),
		identity: z.string().regex(/^[0-9a-f]{64}$/),
	}),
);
export type AllowedAsk = z.infer<typeof AllowedAskSchema>;
export const ALWAYS_ALLOW_MAX = 50;

/** What a schedule is about (#1020): a project, or nothing (no code). */
export const ScheduleSubjectSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(["project", "none"]),
);
export type ScheduleSubject = z.infer<typeof ScheduleSubjectSchema>;

/** A saved composer (#1020): the subject, the text, the agent chips, plus when it runs. */
export const ScheduleInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: z.string().trim().min(1).max(120),
		/** Retired: refused rather than dropped, so an older client's service schedule isn't saved on nothing. */
		serviceId: z
			.null({
				message:
					"Schedules no longer run on a service. Pick a project or none.",
			})
			.optional(),
		/** Null: a schedule with no code. */
		repositoryId: z.string().uuid().nullable().default(null),
		brief: z.string().trim().min(1).max(4000),
		recurrence: RecurrenceSchema,
		harness: z.enum(HARNESS_IDS),
		/** Null: the harness's external login, kept when Settings' defaults change (#1398). */
		agentInstance: AgentInstanceIdSchema.nullable().optional(),
		model: z.string().min(1).max(200).nullable(),
		effort: z.string().min(1).max(64).nullable(),
		/** The agent's Fast mode; null leaves it to the agent. */
		fast: z.boolean().nullable().optional(),
		/** Null: the level alert-started runs use. */
		accessLevel: AccessLevelSchema.nullable().default(null),
		whenAsks: WhenAsksSchema.default("decide"),
		missedPolicy: MissedPolicySchema,
		catchUpMinutes: z.number().int().min(15).max(1440),
	}),
);
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

export const ScheduleSchema = /* @__PURE__ */ lazySchema(() =>
	ScheduleInputSchema.extend({
		id: z.string(),
		subject: ScheduleSubjectSchema,
		/** The project's name; null when it is not about a project. */
		repositoryName: z.string().nullable(),
		alwaysAllow: z.array(AllowedAskSchema),
		/** "Every weekday at 09:00", in the schedule's time zone. */
		description: z.string(),
		shape: RecurrenceShapeSchema,
		enabled: z.boolean(),
		pausedReason: z.string().nullable(),
		nextRunAt: DateStringSchema.nullable(),
		lastTick: ScheduleTickSchema.nullable(),
		/** The run still going, if any; a tick due meanwhile is skipped. */
		liveRunId: z.string().nullable(),
		/** Its recent runs whose threads finished unopened (#1101 category 22). */
		unreadRuns: z.number().int().nonnegative().optional(),
		revision: z.number().int(),
		createdAt: DateStringSchema,
		updatedAt: DateStringSchema,
	}),
);
export type Schedule = z.infer<typeof ScheduleSchema>;

/** Housekeeping PrismaLens runs itself; shown, never edited. */
export const BuiltInJobSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		description: z.string(),
		cadence: z.string(),
		lastRunAt: DateStringSchema.nullable(),
		lastResult: z.string().nullable(),
		ok: z.boolean().nullable(),
		nextRunAt: DateStringSchema.nullable(),
	}),
);
export type BuiltInJob = z.infer<typeof BuiltInJobSchema>;

/** Every device reads the same list; `canEdit` is true only on the host (#979, #982). */
export const ScheduleAccessSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		canEdit: z.boolean(),
	}),
);

export const ScheduleListResponseSchema = /* @__PURE__ */ lazySchema(() =>
	ScheduleAccessSchema.extend({
		schedules: z.array(ScheduleSchema),
		builtIns: z.array(BuiltInJobSchema),
	}),
);

export const ScheduleDetailSchema = /* @__PURE__ */ lazySchema(() =>
	ScheduleAccessSchema.extend({
		schedule: ScheduleSchema,
		ticks: z.array(ScheduleTickSchema),
		nextCursor: z.string().nullable(),
	}),
);

export type ScheduleDetail = z.infer<typeof ScheduleDetailSchema>;

export const ScheduleDetailQuerySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		cursor: z.string().optional(),
		limit: z.coerce.number().int().min(1).max(100).default(30),
	}),
);

export const SchedulePreviewInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		recurrence: RecurrenceSchema,
	}),
);

export const SchedulePreviewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		description: z.string().nullable(),
		shape: RecurrenceShapeSchema.nullable(),
		next: z.array(DateStringSchema),
		/** Set when the next 30 days hold a clock change that moves or repeats a run. */
		dstNote: z.string().nullable(),
		error: z.string().nullable(),
	}),
);

export const ScheduleUpdateSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		/** The revision the editor read; a stale one is refused rather than overwriting. */
		revision: z.number().int(),
		schedule: ScheduleInputSchema,
		revoke: AllowedAskSchema.optional(),
	}),
);

export const ScheduleUpdatedSchema = /* @__PURE__ */ lazySchema(() =>
	ScheduleSchema.extend({
		clearedGrants: z.object({
			count: z.number().int().nonnegative(),
			identities: z.array(AllowedAskSchema),
		}),
	}),
);

export const ScheduleEnabledSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		enabled: z.boolean(),
	}),
);

export const ScheduleIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string() }),
);

/** Any device that may start threads may create, change or run a schedule; the others look (#982). */
export const SCHEDULE_VIEW_ONLY =
	"This device can view schedules, not change them.";
