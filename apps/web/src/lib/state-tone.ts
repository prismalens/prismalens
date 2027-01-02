// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	isRunStateLive,
	type RunState,
	type StatePhase,
	WORKFLOW_STATUS_PHASE,
	type WorkflowStatus,
} from "@prismalens/wire";

/** One meaning set per hue (look ruling §1.2); this file picks them. */
export type StateTone =
	| "danger"
	| "warn"
	| "ok"
	| "live"
	| "accent"
	| "neutral"
	| "quiet"
	| "sev-high"
	| "sev-low"
	/** @deprecated danger; the last look PR removes the old names. */
	| "critical"
	/** @deprecated sev-high */
	| "high"
	/** @deprecated warn */
	| "medium"
	/** @deprecated sev-low */
	| "low"
	/** @deprecated quiet */
	| "info"
	/** @deprecated warn */
	| "stale"
	/** @deprecated live */
	| "active"
	/** @deprecated ok */
	| "done"
	/** @deprecated danger */
	| "failed";

/**
 * The only place a state becomes a colour (look ruling §1.3). The meaning of
 * each value is the contracts package's (state-semantics); this file says how
 * a meaning looks. One hue per meaning; everything else is neutral.
 */
function lookup<K extends string, V>(
	table: Record<K, V>,
	key: string,
): V | undefined {
	return Object.hasOwn(table, key) ? table[key as K] : undefined;
}

/** A persisted run: running live, completed ok, failed danger, cancelled is a stop. */
export function runStatusTone(status: WorkflowStatus | string): StateTone {
	if (status === "cancelled") return "neutral";
	const phase = lookup(WORKFLOW_STATUS_PHASE, status);
	if (!phase) return "neutral";
	if (phase === "live") return "live";
	if (phase === "done") return "ok";
	if (phase === "failed") return "danger";
	return "neutral";
}

/** A run's own state word (#743 §2): live states breathe; a stop is the operator's, neutral. */
export function runStateTone(state: RunState): StateTone {
	if (isRunStateLive(state)) return "live";
	if (state === "stopped") return "neutral";
	return state === "failed" ? "danger" : "ok";
}
