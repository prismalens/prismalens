// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { HookResult } from "@prismalens/agent-host";
import {
	type CanonicalEvent,
	SAVED_COMMAND_SCRIPTS,
	type ScriptMoment,
	type ScriptRunStatus,
} from "@prismalens/wire";
import { homeTree } from "../../host/config/index.js";

type ScriptRun = Extract<CanonicalEvent, { kind: "script_run" }>;

/** How a script ended, or that its saved command could not be read and so never ran. */
export type ScriptResult = Omit<HookResult, "status"> & {
	status: ScriptRunStatus;
};

const TAIL_LINES = 40;
const TAIL_CHARS = 4_000;

/** A script's result as its event's own fields; output longer than the event keeps goes to a file in the run's data. */
export async function scriptRunBody(
	runId: string,
	moment: ScriptMoment,
	batch: string,
	index: number,
	result: ScriptResult,
	checkout?: string,
): Promise<
	Omit<ScriptRun, "runId" | "branchId" | "path" | "seq" | "ts" | "label">
> {
	const whole = stripVTControlCharacters(result.output).trimEnd();
	const tail = whole
		.split(/\r?\n/)
		.slice(-TAIL_LINES)
		.join("\n")
		.slice(-TAIL_CHARS);
	let file: string | undefined;
	if (
		tail.length < whole.replaceAll("\r\n", "\n").length &&
		/^[A-Za-z0-9_-]+$/.test(runId)
	)
		try {
			const dir = join(homeTree.dataRuns(), runId, "scripts");
			await mkdir(dir, { recursive: true });
			const at = join(dir, `${batch}-${index + 1}.log`);
			await writeFile(at, whole);
			file = at;
		} catch {
			// The event's own last lines are what is left to show.
		}
	const saved = Object.values(SAVED_COMMAND_SCRIPTS).find(
		(s) => s.moment === moment,
	);
	return {
		kind: "script_run",
		moment,
		batch,
		name: (result.name ?? saved?.name ?? "Script").slice(0, 200),
		// "repo" is what a run's only checkout is called, never a name a person gave.
		...(checkout && checkout !== "repo" ? { where: checkout } : {}),
		status: result.status,
		exitCode: result.exitCode,
		output: tail,
		...(file ? { file } : {}),
	};
}
