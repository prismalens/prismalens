// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the script dialog checks a script without loading a schema (#1130).

/** A project's own scripts (#1176): stored in its metadata, beside the ones its folder declares. */
export const PROJECT_SCRIPTS_MAX = 50;
export const PROJECT_SCRIPT_NAME_MAX = 60;
export const PROJECT_SCRIPT_COMMAND_MAX = 1000;

/** When a script runs by itself; one with none runs only by a person's press. */
export const SCRIPT_MOMENTS = ["worktree-made", "worktree-removed"] as const;
export type ScriptMoment = (typeof SCRIPT_MOMENTS)[number];

/** The saved Setup and Teardown commands, listed among the scripts by these ids. */
export const SAVED_COMMAND_SCRIPTS = {
	setup: { name: "Setup", moment: "worktree-made" },
	teardown: { name: "Cleanup", moment: "worktree-removed" },
} as const satisfies Record<string, { name: string; moment: ScriptMoment }>;
export type SavedCommandId = keyof typeof SAVED_COMMAND_SCRIPTS;
export const isSavedCommand = (id: string | undefined): id is SavedCommandId =>
	id === "setup" || id === "teardown";
