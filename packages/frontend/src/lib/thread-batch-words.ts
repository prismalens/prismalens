// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadBatchAction,
	ThreadBatchCount,
	ThreadBatchResult,
} from "@prismalens/contracts";

export const BATCH_DID: Record<ThreadBatchAction, string> = {
	stop: "stopped",
	settle: "settled",
	archive: "archived",
	delete: "deleted",
};

export const threadCount = (n: number) =>
	`${n} ${n === 1 ? "thread" : "threads"}`;

const names = (list: { title: string | null }[], total = list.length) =>
	`${list.map((t) => t.title || "Untitled").join(", ")}${total > list.length ? " and more" : ""}`;

/** What a delete takes with it, one line each; the last says what stays. */
export function deleteLines(c: ThreadBatchCount): string[] {
	const lines: string[] = [];
	if (c.under) lines.push(`Also deletes ${threadCount(c.under)} under it`);
	if (c.promoted.length)
		lines.push(`Including threads you kept: ${names(c.promoted)}`);
	if (c.running)
		lines.push(
			`Stops ${threadCount(c.running)} still running: ${names(c.runningThreads, c.running)}`,
		);
	if (c.worktrees.length)
		lines.push(
			`Leaves ${c.worktrees.length} ${c.worktrees.length === 1 ? "folder" : "folders"} with unsaved work on disk: ${c.worktrees.map((w) => w.dir.split(/[\\/]/).pop()).join(", ")}`,
		);
	return lines;
}

/** Why a batch changed nothing. */
export const whyNone = (r: ThreadBatchResult) =>
	r.outcomes.find((o) => o.reason)?.reason ?? "Nothing was changed.";
