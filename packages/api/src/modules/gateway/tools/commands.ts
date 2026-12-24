// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	defineHarnessTool,
	type HarnessTool,
	registered,
	type ToolOutcome,
} from "@prismalens/integrations/harness";
import { z } from "zod";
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

/** Commands that outlive the turn (#1334 C6); the api starts them behind its own approval. */
export interface CommandsData {
	start(
		runId: string,
		input: z.output<typeof CommandStartInput>,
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
			run: (input, ctx) => data.start(ctx.runId, input),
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
