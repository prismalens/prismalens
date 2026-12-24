// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Groups a person arranges threads in: no owner, agent or status, nested to any depth. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import { QueryFlagSchema } from "./thread-window.js";

const name = () => z.string().trim().min(1).max(120);
/** Any short text: what it looks like is the client's own. */
const look = () => z.string().trim().min(1).max(64);
const threadIds = () =>
	z
		.array(z.string().uuid())
		.min(1)
		.max(1000)
		.refine((ids) => new Set(ids).size === ids.length, {
			message: "Each thread can be named once.",
		});
/** Where a drop lands: beside one row of the list; neither is no place of its own. */
const beside = {
	beforeId: z.string().uuid().optional(),
	afterId: z.string().uuid().optional(),
};
const oneSide = (v: { beforeId?: string; afterId?: string }) =>
	!(v.beforeId && v.afterId);
const ONE_SIDE = {
	message: "Name one neighbour, not both.",
	path: ["afterId"],
};

/** One group by its own fields. */
export const ThreadGroupInfoSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		name: z.string(),
		color: z.string().nullable(),
		icon: z.string().nullable(),
		parentGroupId: z.string().nullable(),
		/** Compared only with groups on the same level, lowest first. */
		position: z.number(),
	}),
);
export type ThreadGroupInfo = z.infer<typeof ThreadGroupInfoSchema>;

/**
 * A group and its own threads, counted without archived ones and without nested groups.
 * `threads`, `settled` and `pinned` never overlap: all three at 0 is nothing to show.
 */
export const ThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	ThreadGroupInfoSchema.extend({
		threads: z.number().int().nonnegative(),
		/** Of `threads`, those waiting on an answer. A pinned one counts in Pinned, not here. */
		asking: z.number().int().nonnegative(),
		/** Of `threads`, those that need you for any other reason. */
		failed: z.number().int().nonnegative(),
		settled: z.number().int().nonnegative(),
		/** Its pinned threads that aren't settled. */
		pinned: z.number().int().nonnegative(),
	}),
);
export type ThreadGroup = z.infer<typeof ThreadGroupSchema>;

export const ThreadGroupListSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ groups: z.array(ThreadGroupSchema) }),
);
export type ThreadGroupList = z.infer<typeof ThreadGroupListSchema>;

export const CreateThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		name: name(),
		parentGroupId: z.string().uuid().nullable().optional(),
		color: look().nullable().optional(),
		icon: look().nullable().optional(),
		/** Threads that move into it; they sort by activity there. */
		threadIds: threadIds().optional(),
	}),
);
export type CreateThreadGroupInput = z.infer<typeof CreateThreadGroupSchema>;

export const CreateThreadGroupResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ group: ThreadGroupInfoSchema, undo: z.string() }),
);

export const UpdateThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string().uuid(),
		name: name().optional(),
		/** Null clears it. */
		color: look().nullable().optional(),
		icon: look().nullable().optional(),
	}),
);
export type UpdateThreadGroupInput = z.infer<typeof UpdateThreadGroupSchema>;

export const MoveThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			id: z.string().uuid(),
			/** The group it moves into; null is the top level. */
			parentGroupId: z.string().uuid().nullable(),
			/** A group on that level; with neither it goes first there. */
			...beside,
		})
		.refine(oneSide, ONE_SIDE),
);
export type MoveThreadGroupInput = z.infer<typeof MoveThreadGroupSchema>;

export const AssignThreadsSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			threadIds: threadIds(),
			/** Null takes them out of their groups. */
			groupId: z.string().uuid().nullable(),
			/** A thread shown in that list; with neither they have no place and sort by activity. */
			...beside,
		})
		.refine(oneSide, ONE_SIDE),
);
export type AssignThreadsInput = z.infer<typeof AssignThreadsSchema>;

export const PinOrderSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			threadId: z.string().uuid(),
			/** A thread shown in Pinned. */
			...beside,
		})
		.refine(oneSide, ONE_SIDE),
);
export type PinOrderInput = z.infer<typeof PinOrderSchema>;

/** One hand-ordered list of threads: a group's, the ungrouped one, or Pinned. */
export const ThreadListKeySchema = /* @__PURE__ */ lazySchema(() =>
	z.union([z.string().uuid(), z.enum(["none", "pinned"])]),
);
export const UnorderThreadsSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ list: ThreadListKeySchema }),
);

/** `undo` takes the action back; null when it changed nothing. */
export const ThreadOrderResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ undo: z.string().nullable() }),
);
export type ThreadOrderResponse = z.infer<typeof ThreadOrderResponseSchema>;

export const UndoThreadOrderSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ undo: z.string().max(80) }),
);

/**
 * `ended`: too long ago, already undone, or the app restarted since. `changed`: everything it
 * would put back has moved since. Neither writes anything.
 */
export const UNDO_OUTCOMES = ["undone", "ended", "changed"] as const;
export const UndoResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		outcome: z.enum(UNDO_OUTCOMES),
		/** The moved threads left where they are, and the new group when it was kept. */
		skipped: z.array(z.string()),
	}),
);
export type UndoResponse = z.infer<typeof UndoResponseSchema>;

export const DeleteThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		params: z.object({ id: z.string().uuid() }),
		query: z.object({
			/** Refuse when it holds any thread or group, hidden and archived ones included. */
			ifEmpty: QueryFlagSchema,
		}),
	}),
);
export const DeleteThreadGroupResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ restore: z.string() }),
);
export const RestoreThreadGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ restore: z.string().max(80) }),
);

export const SETTLE_LEFT_REASONS = [
	"running",
	"asking",
	"failed",
	"waiting",
	"owes_work",
	"pinned",
	"changed",
] as const;
export type SettleLeftReason = (typeof SETTLE_LEFT_REASONS)[number];

/** "Settle finished": what it settled, and each thread it left with one reason. */
export const SettleGroupResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		/** Takes this settle back until `undoUntil`; null when it settled nothing. */
		settled: z.string().nullable(),
		ids: z.array(z.string()),
		undoUntil: DateStringSchema.nullable(),
		left: z.array(
			z.object({ id: z.string(), reason: z.enum(SETTLE_LEFT_REASONS) }),
		),
	}),
);
export type SettleGroupResponse = z.infer<typeof SettleGroupResponseSchema>;

export const UnsettleGroupSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ settled: z.string().max(80) }),
);
export const UnsettleGroupResponseSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		ids: z.array(z.string()),
		/** `ended`: its Undo window closed. `changed`: settled or reopened again since. */
		left: z.array(
			z.object({ id: z.string(), reason: z.enum(["ended", "changed"]) }),
		),
	}),
);
export type UnsettleGroupResponse = z.infer<typeof UnsettleGroupResponseSchema>;

/** Why the list refused: `stale` is a list that changed under the drop, `loop` a group inside itself. */
export const ThreadGroupRefusalSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ reason: z.enum(["stale", "loop", "not_empty"]) }),
);
