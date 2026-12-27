// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { threadFolder } from "../../../agents/engine/index.js";
import {
	defineHarnessTool,
	type Failure,
	type HarnessTool,
	isFailure,
	registered,
	type ToolOutcome,
} from "../../../integrations/harness/index.js";
import { ANYWHERE } from "./serves.js";

export const COMMAND_CHARS = 8_000;

export const CommandStartInput = z.object({
	command: z.string().trim().min(1).max(COMMAND_CHARS),
	reason: z.string().trim().min(1).max(500),
	requestId: z.string().trim().min(1).max(100),
});

/** How one command stands, as its agent reads it. */
export interface CommandView {
	id: string;
	command: string;
	state: "running" | "exited" | "stopped" | "unknown" | "failed";
	startedAt: string;
	endedAt?: string;
	exitCode?: number;
	signal?: string;
	error?: string;
	/** What an `unknown` end means, in words. */
	note?: string;
	/** Only when read by id: the end of its output, and how many bytes it wrote in all. */
	output?: string;
	outputBytes?: number;
}

/** Commands that outlive the turn (#1334 C6). */
export interface CommandsData {
	/** The folder a thread's commands run in, or why it has none. */
	folder(runId: string): Promise<string | Failure>;
	/** Starts once per `requestId`; `approvedIn` is the folder the person allowed it in. */
	start(
		runId: string,
		input: z.output<typeof CommandStartInput>,
		approvedIn?: string,
	): Promise<ToolOutcome>;
	read(runId: string, id?: string): Promise<ToolOutcome>;
	stop(runId: string, id: string): Promise<ToolOutcome>;
}

export function commandTools(data: CommandsData): HarnessTool[] {
	return [
		defineHarnessTool({
			...registered("pl_command_start"),
			group: "core",
			serves: ANYWHERE,
			input: CommandStartInput,
			reads: async ({ command }, ctx) => {
				const cwd = await data.folder(ctx.runId);
				return isFailure(cwd)
					? null
					: {
							action: {
								kind: "execute",
								title: command,
								rawInput: { command },
							},
							folder: threadFolder(cwd),
						};
			},
			askFirst: async ({ command, reason }, ctx) => {
				const cwd = await data.folder(ctx.runId);
				return isFailure(cwd)
					? cwd
					: {
							title: "Run a background command",
							detail: `${reason}\n\n${command}\n\nIn ${cwd}`,
							pins: { cwd },
						};
			},
			done: (value) =>
				`the command is running; read it with pl_command_read, id ${(value as CommandView).id}.`,
			run: (input, ctx) => data.start(ctx.runId, input, ctx.approved?.cwd),
		}),
		defineHarnessTool({
			...registered("pl_command_read"),
			group: "core",
			serves: ANYWHERE,
			input: z.object({ id: z.string().uuid().optional() }),
			run: (input, ctx) => data.read(ctx.runId, input.id),
		}),
		defineHarnessTool({
			...registered("pl_command_stop"),
			group: "core",
			serves: ANYWHERE,
			input: z.object({ id: z.string().uuid() }),
			run: (input, ctx) => data.stop(ctx.runId, input.id),
		}),
	];
}
