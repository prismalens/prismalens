// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
/**
 * Attention (#1101 categories 3 and 4): what happened to threads while the operator
 * was not watching, where they have read each thread to, and how they want to hear.
 * Read state belongs to the one local operator, not to a device.
 */
import { THREAD_NOTICES } from "./attention-values.js";
import { DateStringSchema, SeveritySchema } from "./common.js";
import { ThreadStatusSchema } from "./thread-status.js";

/** What happened: a thread newly needs you, finished, failed, hit a limit, got blocked, a trigger started it, or its agent left the user a note. */
export const ATTENTION_KINDS = [
	"needs_you",
	"limited",
	"blocked",
	"failed",
	"finished",
	"started",
	"note",
] as const;
export const AttentionKindSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(ATTENTION_KINDS),
);
export type AttentionKind = z.infer<typeof AttentionKindSchema>;

/** The three event groups the Notifications page lets the operator choose. */
export type AttentionGroup = "needs_you" | "finished" | "failed";

export function attentionGroup(kind: AttentionKind): AttentionGroup | null {
	return THREAD_NOTICES[kind].choice;
}

export const AttentionThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		title: z.string().nullable(),
		kind: z.string(),
		/** The thread whose agent started it: a started thread's ask names its starter (#1101 cat 8). */
		startedBy: z
			.object({ id: z.string(), title: z.string().nullable() })
			.nullable(),
		incident: z
			.object({
				id: z.string(),
				number: z.number().int().nullable(),
				severity: SeveritySchema,
			})
			.nullable(),
		/** An incident's handover: the report's cause and its first next command. */
		cause: z.string().nullable(),
		nextCommand: z.string().nullable(),
		/** The agent's last sentence, else the run's summary: a chat's answer. */
		answer: z.string().nullable(),
		/** A failed run's recorded error and why it ended, for the card's cause in words. */
		error: z.string().nullable(),
		endReason: z.string().nullable(),
		status: ThreadStatusSchema.nullable(),
		follow: z.enum(["watch", "mute"]).nullable(),
	}),
);
export type AttentionThread = z.infer<typeof AttentionThreadSchema>;

export const AttentionEventSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		threadId: z.string(),
		kind: AttentionKindSchema,
		/** The ask, the limit's reset line, the failure, or the trigger. */
		detail: z.string().nullable(),
		/** A limit's reset time, when it has one. */
		resetsAt: DateStringSchema.nullable(),
		at: DateStringSchema,
		readAt: DateStringSchema.nullable(),
		/** The rules let it raise a notification (follow, mute, roll-up). */
		notify: z.boolean(),
		/** The operator was viewing the thread on some device when it happened. */
		silenced: z.boolean(),
		/** The status this event moved the thread to; `thread.status` is the one it has now. */
		status: ThreadStatusSchema.nullish(),
		thread: AttentionThreadSchema,
	}),
);
export type AttentionEvent = z.infer<typeof AttentionEventSchema>;

export const AttentionEventsInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		filter: z.enum(["unread", "all"]).default("unread"),
		limit: z.coerce.number().int().min(1).max(200).default(50),
	}),
);
export type AttentionEventsInput = z.infer<typeof AttentionEventsInputSchema>;

export const AttentionEventsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		events: z.array(AttentionEventSchema),
		/** Threads with an unread event, as the list draws one row per thread (#1193). */
		unread: z.number().int().nonnegative(),
	}),
);
export type AttentionEvents = z.infer<typeof AttentionEventsSchema>;

/** Home's away view: unread changes grouped by thread, newest first. */
export const AwayViewSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** When the operator was last here before this visit; null when never away. */
		since: DateStringSchema.nullable(),
		/** The gap was long enough for a card per thread. */
		long: z.boolean(),
		groups: z.array(
			z.object({
				root: AttentionThreadSchema,
				/** The group's one thread and its newest unread events; started threads never roll up (#1101 cat 3). */
				threads: z.array(
					z.object({
						thread: AttentionThreadSchema,
						events: z.array(AttentionEventSchema),
					}),
				),
			}),
		),
	}),
);
export type AwayView = z.infer<typeof AwayViewSchema>;

export const ThreadReadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Where the operator read to; null when never opened. */
		readAt: DateStringSchema.nullable(),
		/** The first event after it worth landing on, or null when nothing is unseen. */
		firstUnseen: z.string().nullable(),
		/** Messages after the read position. */
		newCount: z.number().int().nonnegative(),
	}),
);
export type ThreadRead = z.infer<typeof ThreadReadSchema>;

export const MarkThreadReadInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** The last event key shown on screen in a visible tab. */
		key: z.string().min(1).max(200),
	}),
);

export const PresenceInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** The thread on screen in this visible tab, or null for any other page. */
		threadId: z.string().uuid().nullable(),
		/** False drops this device's lease (the tab went hidden or closed). */
		visible: z.boolean(),
	}),
);

export const PresenceSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** How long the lease holds without a renewal. */
		ttlMs: z.number().int(),
	}),
);

export const NOTIFY_MODES = ["off", "notifications", "sound", "both"] as const;
export const NotifyModeSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(NOTIFY_MODES),
);
export type NotifyMode = z.infer<typeof NotifyModeSchema>;

export const NOTICE_GROUPS = [
	"threads",
	"pullRequests",
	"projects",
	"app",
] as const;
export type NoticeGroup = (typeof NOTICE_GROUPS)[number];
export const NOTICE_POLICIES = ["off", "background", "always"] as const;
export type NoticePolicy = (typeof NOTICE_POLICIES)[number];

export const NotifyPrefsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		mode: NotifyModeSchema,
		groups: z.record(z.enum(NOTICE_GROUPS), z.enum(NOTICE_POLICIES)).optional(),
		events: z.object({
			needsYou: z.boolean(),
			finished: z.boolean(),
			failed: z.boolean(),
		}),
		when: z.enum(["unfocused", "always"]),
	}),
);
export type NotifyPrefs = z.infer<typeof NotifyPrefsSchema>;

export const FollowInputSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		/** watch: notify when it finishes; mute: never notify; null: the defaults. */
		follow: z.enum(["watch", "mute"]).nullable(),
	}),
);

export const DeliveryClientSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().min(1).max(100),
		shell: z.boolean(),
		native: z.boolean().optional(),
		focused: z.boolean(),
		viewing: z.string().uuid().nullable(),
		reset: z.boolean().optional(),
		leave: z.boolean().optional(),
	}),
);
export type DeliveryClient = z.infer<typeof DeliveryClientSchema>;

export const DeliverySchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		channel: z.enum(["app", "native"]),
		interrupt: z.boolean(),
		sound: z.boolean(),
		threadId: z.string().nullable(),
		eventId: z.string(),
		count: z.number().int().positive(),
		kind: AttentionKindSchema,
	}),
);
export type Delivery = z.infer<typeof DeliverySchema>;
