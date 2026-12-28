// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadBatchCount, ThreadBatchResult } from "@prismalens/wire";

const counted = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

export const threadCount = (n: number) => counted(n, "thread");

const names = (list: { title: string | null }[], total: number) =>
	`${list.map((t) => t.title || "Untitled").join(", ")}${total > list.length ? " and more" : ""}`;

/** The thread's schedules: a delete removes an agent's and keeps a person's. */
export interface DeletedSchedules {
	agents: number;
	people: number;
}

/** What a delete takes with it, one line each; the last ones say what stays. */
export function deleteLines(
	c: ThreadBatchCount,
	schedules: DeletedSchedules,
): string[] {
	const lines: string[] = [];
	const also = [
		c.subagents && counted(c.subagents, "sub-agent"),
		c.sideQuestions && counted(c.sideQuestions, "side question"),
	].filter(Boolean);
	if (also.length) lines.push(`Also deletes its ${also.join(" and ")}`);
	if (schedules.agents)
		lines.push(
			`Also deletes ${counted(schedules.agents, "schedule")} its agent made`,
		);
	if (c.running)
		lines.push(
			`Stops ${threadCount(c.running)} still running: ${names(c.runningThreads, c.running)}`,
		);
	if (c.waiting)
		lines.push(
			`${counted(c.waiting, "message is", "messages are")} still waiting and will be deleted`,
		);
	if (c.editing)
		lines.push(`${counted(c.editing, "unfinished edit")} will be lost`);
	if (c.worktrees.length)
		lines.push(
			`Leaves ${counted(c.worktrees.length, "folder")} with unsaved work on disk: ${c.worktrees.map((w) => w.dir.split(/[\\/]/).pop()).join(", ")}`,
		);
	if (schedules.people)
		lines.push(
			`${counted(schedules.people, "schedule")} you made ${schedules.people === 1 ? "stays" : "stay"}, without a thread`,
		);
	return lines;
}

/** Why a batch changed nothing. */
export const whyNone = (r: ThreadBatchResult) =>
	r.outcomes.find((o) => o.reason)?.reason ?? "Nothing was changed.";
