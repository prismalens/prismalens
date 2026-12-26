// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { HookResult } from "@prismalens/agent-host";
import { homeTree } from "@prismalens/config";
import {
	type CanonicalEvent,
	SAVED_COMMAND_SCRIPTS,
	type ScriptMoment,
} from "@prismalens/contracts";

type ScriptRun = Extract<CanonicalEvent, { kind: "script_run" }>;

const TAIL_LINES = 40;
const TAIL_CHARS = 4_000;

/** A script's result as its event's own fields; output longer than the event keeps goes to a file in the run's data. */
export function scriptRunBody(
	runId: string,
	moment: ScriptMoment,
	batch: string,
	index: number,
	result: HookResult,
	checkout?: string,
): Omit<ScriptRun, "runId" | "branchId" | "path" | "seq" | "ts" | "label"> {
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
			mkdirSync(dir, { recursive: true });
			file = join(dir, `${batch}-${index + 1}.log`);
			writeFileSync(file, whole);
		} catch {
			file = undefined;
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
