// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AccessLevelSchema,
	THREAD_MESSAGE_CHARS,
	ThreadBatchActionSchema,
	ThreadMessageModeSchema,
	ThreadSectionSchema,
} from "@prismalens/contracts/schemas";
import {
	defineHarnessTool,
	type HarnessTool,
	registered,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { z } from "zod";
import { ANYWHERE } from "./serves.js";

/** The caller's own key for a call; a retry with the same key never repeats it. */
const REQUEST_ID = z.string().trim().min(1).max(100);
/** A thread's link or id, or `starter`. */
const THREAD = z.string().trim().min(1).max(300);

export const ThreadStartInput = z.object({
	title: z.string().trim().min(3).max(80),
	brief: z.string().trim().min(20).max(6_000),
	agent: z.string().trim().min(1).max(64).optional(),
	model: z.string().trim().min(1).max(200).optional(),
	effort: z.string().trim().min(1).max(64).optional(),
	access: AccessLevelSchema.optional(),
	workspace: z
		.object({
			kind: z.enum(["new_from_parent", "new_from_ref", "same_project_fresh"]),
			ref: z
				.string()
				.regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/)
				.optional(),
		})
		.refine((w) => w.kind !== "new_from_ref" || !!w.ref, {
			message: "new_from_ref needs `ref`",
			path: ["ref"],
		})
		.default({ kind: "new_from_parent" }),
	/** What reaches the starter when the thread finishes a turn. */
	report: z.enum(["on_end", "none"]).default("on_end"),
	requestId: REQUEST_ID,
});

export const ThreadSendInput = z.object({
	to: THREAD,
	text: z.string().trim().min(1).max(THREAD_MESSAGE_CHARS),
	mode: ThreadMessageModeSchema.default("queue"),
	requestId: REQUEST_ID,
});

export const ThreadRewindInput = z.object({
	id: THREAD,
	/** Sent messages from the newest: 1 is the last. */
	back: z.number().int().min(1).max(20).default(1),
	text: z.string().trim().min(1).max(THREAD_MESSAGE_CHARS),
	requestId: REQUEST_ID,
});

export const ThreadBatchInput = z
	.object({
		action: ThreadBatchActionSchema,
		threads: z.array(THREAD).min(1).max(200).optional(),
		filter: z
			.object({
				startedByMe: z.boolean().optional(),
				section: ThreadSectionSchema.optional(),
				repositoryId: z.string().uuid().optional(),
				archived: z.boolean().optional(),
				search: z.string().trim().min(1).max(200).optional(),
				/** No activity for this many days. */
				quietDays: z.number().int().min(1).max(3_650).optional(),
			})
			.strict()
			.refine(
				(f) => Object.values(f).some((v) => v !== undefined && v !== false),
				{
					message: "Give at least one condition",
				},
			)
			.optional(),
		reason: z.string().trim().min(1).max(500),
		requestId: REQUEST_ID,
	})
	.refine((v) => !!v.threads !== !!v.filter, {
		message: "Pass `threads` or `filter`, not both",
	});

/** What the thread tools do; the api answers, gated by the host's approval. */
export interface ThreadTreeData {
	start(
		runId: string,
		input: z.output<typeof ThreadStartInput>,
	): Promise<ToolOutcome>;
	send(
		runId: string,
		input: z.output<typeof ThreadSendInput>,
	): Promise<ToolOutcome>;
	cancel(
		runId: string,
		id: string,
		reason: string,
		requestId: string,
	): Promise<ToolOutcome>;
	/** Bound to the message and its preview before the gate (#1193). */
	rewind(
		runId: string,
		input: z.output<typeof ThreadRewindInput>,
	): Promise<ToolOutcome>;
	/** Counted and fixed before the gate (#1334 L16). */
	batch(
		runId: string,
		input: z.output<typeof ThreadBatchInput>,
	): Promise<ToolOutcome>;
}

/** Threads that start threads (#1101 cat 10): start, message and stop sibling threads. */
export function threadTreeTools(data: ThreadTreeData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_thread_start"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadStartInput,
			run: (input, ctx) => data.start(ctx.runId, input),
		}),
		defineHarnessTool({
			...registered("pl_thread_send"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadSendInput,
			run: (input, ctx) => data.send(ctx.runId, input),
		}),
		defineHarnessTool({
			...registered("pl_thread_cancel"),
			group: "core",
			serves: ANYWHERE,
			input: z.object({
				id: THREAD,
				reason: z.string().trim().min(1).max(500),
				requestId: REQUEST_ID,
			}),
			run: ({ id, reason, requestId }, ctx) =>
				data.cancel(ctx.runId, id, reason, requestId),
		}),
		defineHarnessTool({
			...registered("pl_thread_rewind"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadRewindInput,
			run: (input, ctx) => data.rewind(ctx.runId, input),
		}),
		defineHarnessTool({
			...registered("pl_thread_batch"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadBatchInput,
			run: (input, ctx) => data.batch(ctx.runId, input),
		}),
	];
}
