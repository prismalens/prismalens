// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the agent's note and the thread's row share these words without a schema.

export const SCRIPT_RUN_STATUSES = [
	"ok",
	"failed",
	"silent",
	"capped",
	"aborted",
	"not-started",
	"unreadable",
] as const;
export type ScriptRunStatus = (typeof SCRIPT_RUN_STATUSES)[number];

/** How a script that ran at a moment ended, as the words after its name. */
export function scriptOutcome(run: {
	status: ScriptRunStatus;
	exitCode: number | null;
}): string {
	switch (run.status) {
		case "ok":
			return "finished";
		case "failed":
			return run.exitCode === null
				? "failed"
				: `failed with code ${run.exitCode}`;
		case "silent":
			return "was stopped after 5 minutes without output";
		case "capped":
			return "was stopped at the 60-second limit";
		case "aborted":
			return "was stopped before it finished";
		case "not-started":
			return "could not start";
		case "unreadable":
			return "can't be read in the project's settings, so it does not run";
	}
}
