// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** One action on many threads (#1334 L16): count a set, apply it by its id, undo it. */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { DateStringSchema } from "./common.js";
import { ThreadSectionSchema } from "./thread.js";

export const THREAD_BATCH_ACTIONS = [
	"stop",
	"settle",
	"archive",
	"delete",
] as const;
export const ThreadBatchActionSchema = /* @__PURE__ */ lazySchema(() =>
	z.enum(THREAD_BATCH_ACTIONS),
);
export type ThreadBatchAction = z.infer<typeof ThreadBatchActionSchema>;

/** The most threads one call names; a filter has no limit. */
export const THREAD_BATCH_IDS_MAX = 5_000;

/** Every condition given must hold. */
export const ThreadBatchFilterSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			/** Threads this one's agent started; never forks or side questions. */
			startedBy: z.string().uuid().optional(),
			section: ThreadSectionSchema.optional(),
			repositoryId: z.string().uuid().optional(),
			archived: z.boolean().optional(),
			search: z.string().trim().min(1).max(200).optional(),
			/** Only threads with no activity since this time. */
			quietSince: DateStringSchema.optional(),
		})
		.strict()
		.refine((f) => Object.values(f).some((v) => v !== undefined), {
			message: "Give at least one condition.",
		}),
);
export type ThreadBatchFilter = z.infer<typeof ThreadBatchFilterSchema>;

/** `POST /threads/batch/count`: named threads or a filter, never both. */
export const CountThreadBatchSchema = /* @__PURE__ */ lazySchema(() =>
	z
		.object({
			action: ThreadBatchActionSchema,
			ids: z
				.array(z.string().uuid())
				.min(1)
				.max(THREAD_BATCH_IDS_MAX)
				.optional(),
			filter: ThreadBatchFilterSchema.optional(),
		})
		.refine((v) => !!v.ids !== !!v.filter, {
			message: "Name threads or give a filter, not both.",
		}),
);
export type CountThreadBatch = z.infer<typeof CountThreadBatchSchema>;

const NamedThreadSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ id: z.string(), title: z.string().nullable() }),
);

/** What a confirm shows. The set is fixed here: a thread that matches later is not in it. */
export const ThreadBatchCountSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		batchId: z.string().uuid(),
		action: ThreadBatchActionSchema,
		/** Threads named or matched. */
		threads: z.number().int().nonnegative(),
		/** Delete only: side questions asked in those, removed with them. */
		sideQuestions: z.number().int().nonnegative(),
		/** Of all of them, the running ones; the first few by name. */
		running: z.number().int().nonnegative(),
		runningThreads: z.array(NamedThreadSchema),
		/** Delete: every sub-agent inside those. Stop with `startedBy`: the running ones PrismaLens can stop. */
		subagents: z.number().int().nonnegative(),
		/** Delete only: folders with uncommitted or unpushed work. Their files stay on disk. */
		worktrees: z.array(z.object({ dir: z.string(), reason: z.string() })),
		/** Delete only: messages still waiting in all of them; of those, the ones with an unfinished edit. */
		waiting: z.number().int().nonnegative(),
		editing: z.number().int().nonnegative(),
	}),
);
export type ThreadBatchCount = z.infer<typeof ThreadBatchCountSchema>;

export const ThreadBatchIdSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ batchId: z.string().uuid() }),
);

/** One thread's own outcome; a refused or skipped one never blocks the rest. */
export const ThreadBatchOutcomeSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		id: z.string(),
		title: z.string().nullable(),
		/** A sub-agent's session, when the outcome is a sub-agent's and not the thread's. */
		sessionId: z.string().optional(),
		outcome: z.enum(["done", "skipped", "refused"]),
		reason: z.string().optional(),
	}),
);
export type ThreadBatchOutcome = z.infer<typeof ThreadBatchOutcomeSchema>;

export const ThreadBatchResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		batchId: z.string().uuid(),
		action: ThreadBatchActionSchema,
		outcomes: z.array(ThreadBatchOutcomeSchema),
		done: z.number().int().nonnegative(),
		/** The Undo deadline; null for stop, and when nothing changed. */
		undoUntil: DateStringSchema.nullable(),
	}),
);
export type ThreadBatchResult = z.infer<typeof ThreadBatchResultSchema>;

export const UndoThreadBatchResultSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({ batchId: z.string().uuid(), restored: z.number().int() }),
);
export type UndoThreadBatchResult = z.infer<typeof UndoThreadBatchResultSchema>;

/** `GET /threads/batch/undoable`: what agents did that can still be undone, for the person's Undo. */
export const UndoableBatchesSchema = /* @__PURE__ */ lazySchema(() =>
	z.object({
		batches: z.array(
			z.object({
				batchId: z.string().uuid(),
				action: ThreadBatchActionSchema,
				/** The thread whose agent did it. */
				byThread: z.string(),
				done: z.number().int().nonnegative(),
				undoUntil: DateStringSchema,
			}),
		),
	}),
);
export type UndoableBatches = z.infer<typeof UndoableBatchesSchema>;
