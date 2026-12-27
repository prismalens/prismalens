// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	AccessLevelSchema,
	THREAD_MESSAGE_CHARS,
	ThreadMessageModeSchema,
} from "@prismalens/wire/schemas";
import { z } from "zod";
import {
	type AskedCall,
	defineHarnessTool,
	type Failure,
	type HarnessTool,
	registered,
	type ToolOutcome,
} from "../../../integrations/harness/index.js";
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

/** What the thread tools do; the api answers. The thread's level decides whether the user is asked first. */
export interface ThreadTreeData {
	start(
		runId: string,
		input: z.output<typeof ThreadStartInput>,
	): Promise<ToolOutcome>;
	send(
		runId: string,
		input: z.output<typeof ThreadSendInput>,
	): Promise<ToolOutcome>;
	/** Bound to the message and its preview before it runs (#1193). */
	rewind(
		runId: string,
		input: z.output<typeof ThreadRewindInput>,
	): Promise<ToolOutcome>;
	/** Whether `to` names the thread that started this one. */
	toStarter(runId: string, to: string): Promise<boolean>;
	/** The approval card for a start, or why it can't run. */
	askStart(
		runId: string,
		input: z.output<typeof ThreadStartInput>,
	): Promise<AskedCall | Failure>;
	/** The approval card for an edit, held to the message it showed. */
	askRewind(
		runId: string,
		input: z.output<typeof ThreadRewindInput>,
	): Promise<AskedCall | Failure>;
}

/** Threads that start threads (#1101 cat 10): start, message and edit sibling threads. */
export function threadTreeTools(data: ThreadTreeData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_thread_start"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadStartInput,
			askFirst: (input, ctx) => data.askStart(ctx.runId, input),
			run: (input, ctx) => data.start(ctx.runId, input),
		}),
		defineHarnessTool({
			...registered("pl_thread_send"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadSendInput,
			// The starter asked for the report, so it needs nobody's word at any level.
			unasked: (input, ctx) => data.toStarter(ctx.runId, input.to),
			askFirst: async (input) => ({
				title: `Message a thread: ${input.text.slice(0, 80)}`,
				doing: "messaging a thread",
				detail: `To: ${input.to}\n\n${input.text}`,
			}),
			done: (value) => {
				const sent = value as { status: string; link: string };
				return `the message to ${sent.link} is ${sent.status}.`;
			},
			run: (input, ctx) => data.send(ctx.runId, input),
		}),
		defineHarnessTool({
			...registered("pl_thread_rewind"),
			group: "core",
			serves: ANYWHERE,
			input: ThreadRewindInput,
			askFirst: (input, ctx) => data.askRewind(ctx.runId, input),
			run: (input, ctx) => data.rewind(ctx.runId, input),
		}),
	];
}
