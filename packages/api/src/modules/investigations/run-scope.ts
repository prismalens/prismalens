// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadSubjectKind } from "@prismalens/contracts";

export interface ScopedRun {
	id?: string;
	scheduleId?: string | null;
	serviceId?: string | null;
	repositoryId?: string | null;
}

/** What a thread is about, from its ids (#1020). */
export function threadSubject(run: ScopedRun): ThreadSubjectKind {
	if (run.scheduleId) return "schedule";
	if (run.repositoryId) return "project";
	return "none";
}

/**
 * The runs a run shares a thread list and an admission lock with: its schedule's (#979).
 * A project or no-subject thread is its own unit (#1020).
 */
export type RunScope = { scheduleId: string } | { id: string };

export function runScope(run: ScopedRun): RunScope {
	if (run.scheduleId) return { scheduleId: run.scheduleId };
	if (run.id) return { id: run.id };
	throw new Error("A run with no schedule is scoped by its own id");
}

/** True when a new run on this subject must wait for the live one (one per schedule). */
export function sharesAdmission(run: ScopedRun): boolean {
	return !!run.scheduleId;
}

/** One key per thread list, for grouping rows in memory. */
export function runScopeKey(run: ScopedRun): string {
	if (run.scheduleId) return `schedule:${run.scheduleId}`;
	return `run:${run.id ?? ""}`;
}
