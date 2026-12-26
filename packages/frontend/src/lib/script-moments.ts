// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ProjectMember,
	ProjectScript,
	ScriptMoment,
} from "@prismalens/contracts";

/** What a script waits for, in the words of the dialog and its row. */
export const MOMENT_WORD: Record<ScriptMoment, string> = {
	"worktree-made": "When a worktree is made",
	"worktree-removed": "Before a worktree is removed",
};

export const momentsOf = (s: Pick<ProjectScript, "moments">) =>
	(s.moments ?? []).map((m) => MOMENT_WORD[m]).join(", ");

/** A project's own folder has no name of its own inside it, so it goes by its last part. */
export const memberName = (m: Pick<ProjectMember, "relative" | "path">) =>
	m.relative || (m.path.split(/[\\/]/).filter(Boolean).pop() ?? m.path);

export type StoredScript = ProjectScript & { id: string };
/** The ones a person saved; those its folder declares have no id. */
export const storedScripts = (all: readonly ProjectScript[]) =>
	all.filter((s): s is StoredScript => !!s.id);
