// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What each enum value *means*, in one place, so the API and the UI agree on
 * which runs have ended, and how heavily a
 * severity or priority weighs. Every table is exhaustive over its enum: adding
 * a value to a schema fails the build here until its meaning is declared.
 */

import type { WorkflowStatus } from "./common.js";

/** How heavily a thing weighs against the others of its kind. */
export type StateWeight = "critical" | "high" | "medium" | "low" | "info";

/**
 * Where a thing is in its life.
 * `new` wants a human; `live` is being worked; `watch` is being observed;
 * `done` ended well; `failed` ended badly; `closed` is filed away.
 */
export type StatePhase =
	"new" | "live" | "watch" | "done" | "failed" | "closed";

export const WORKFLOW_STATUS_PHASE: Record<WorkflowStatus, StatePhase> = {
	pending: "watch",
	running: "live",
	completed: "done",
	failed: "failed",
	cancelled: "failed",
};

const ENDED_PHASES: ReadonlySet<StatePhase> = new Set([
	"done",
	"failed",
	"closed",
]);

function keysWhere<K extends string>(
	table: Record<K, StatePhase>,
	pick: (phase: StatePhase) => boolean,
): K[] {
	return (Object.keys(table) as K[]).filter((k) => pick(table[k]));
}

/** Run statuses that will still change: pending and running. */
export const LIVE_WORKFLOW_STATUSES: readonly WorkflowStatus[] = keysWhere(
	WORKFLOW_STATUS_PHASE,
	(p) => !ENDED_PHASES.has(p),
);

/** Run statuses that are final: completed, failed, cancelled. */
export const TERMINAL_WORKFLOW_STATUSES: readonly WorkflowStatus[] = keysWhere(
	WORKFLOW_STATUS_PHASE,
	(p) => ENDED_PHASES.has(p),
);

export function isWorkflowLive(status: string): status is WorkflowStatus {
	return (LIVE_WORKFLOW_STATUSES as readonly string[]).includes(status);
}

export function isWorkflowTerminal(status: string): status is WorkflowStatus {
	return (TERMINAL_WORKFLOW_STATUSES as readonly string[]).includes(status);
}

const time = (v: string | Date | null | undefined): number =>
	v ? new Date(v).getTime() : Number.NaN;

/**
 * What a run is doing, in the run's own words (#743). Kept apart from the
 * incident's lifecycle so "Investigating" never reads as "an agent is working".
 */
export type RunState =
	"starting" | "working" | "stopping" | "stopped" | "failed" | "done";

export function runState(
	status: string,
	opts: { hasEvents?: boolean; stopRequested?: boolean } = {},
): RunState {
	switch (status) {
		case "completed":
			return "done";
		case "failed":
			return "failed";
		case "cancelled":
			return "stopped";
		case "running":
			if (opts.stopRequested) return "stopping";
			return opts.hasEvents ? "working" : "starting";
		default:
			return opts.stopRequested ? "stopping" : "starting";
	}
}

export function isRunStateLive(state: RunState): boolean {
	return state === "starting" || state === "working" || state === "stopping";
}

/** A run is a thread (#673): the alert workflow, or a chat a person's message started. */
export const INVESTIGATION_KINDS = ["chat"] as const;
export type InvestigationKind = (typeof INVESTIGATION_KINDS)[number];

/** What a live turn owes (#673 w59): a report, or an answer. */
export const LIVE_TURNS = ["answer"] as const;
export type LiveTurn = (typeof LIVE_TURNS)[number];

/**
 * Why a failed run ended: a restart cut it off, its provider limited it, its API account
 * blocked it, the host had no disk left for its worktree (#1101), its worktree was deleted,
 * or one of its repositories could not be opened.
 */
export const RUN_END_REASONS = [
	"interrupted",
	"limited",
	"blocked",
	"disk_full",
	"folder_gone",
	"repo_failed",
] as const;
export type RunEndReason = (typeof RUN_END_REASONS)[number];

/** How a thread's last message ended (#673 w59). */
export const TURN_OUTCOMES = ["answered", "stopped", "error"] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];

/**
 * The incident's newest run, of `kind` when given. A row from before kinds
 * existed is an investigation. Chats have no report, so a consumer that wants
 * one asks for `investigation` (#673).
 */
export function latestRun<
	R extends { kind?: string | null; createdAt: string | Date },
>(
	incident: { investigations?: readonly R[] | null },
	opts: { kind?: InvestigationKind } = {},
): R | null {
	let newest: R | null = null;
	for (const run of incident.investigations ?? []) {
		if (opts.kind && (run.kind ?? "chat") !== opts.kind) continue;
		if (!newest || time(run.createdAt) > time(newest.createdAt)) newest = run;
	}
	return newest;
}
