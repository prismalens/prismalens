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

const names = (list: { title: string | null }[], total: number) =>
	`${list.map((t) => t.title || "Untitled").join(", ")}${total > list.length ? " and more" : ""}`;

/** What a delete takes with it, one line each; the last says what stays. */
export function deleteLines(c: ThreadBatchCount): string[] {
	const lines: string[] = [];
	const also = [
		c.subagents &&
			`${c.subagents} ${c.subagents === 1 ? "sub-agent" : "sub-agents"}`,
		c.sideQuestions &&
			`${c.sideQuestions} ${c.sideQuestions === 1 ? "side question" : "side questions"}`,
	].filter(Boolean);
	if (also.length) lines.push(`Also deletes its ${also.join(" and ")}`);
	if (c.running)
		lines.push(
			`Stops ${threadCount(c.running)} still running: ${names(c.runningThreads, c.running)}`,
		);
	if (c.waiting)
		lines.push(
			`${c.waiting} ${c.waiting === 1 ? "message is" : "messages are"} still waiting and will be deleted`,
		);
	if (c.editing)
		lines.push(
			`${c.editing} unfinished ${c.editing === 1 ? "edit" : "edits"} will be lost`,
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
