// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { NO_MODE_KEY } from "@prismalens/config/harness";
import {
	ACCESS_LEVEL_LABEL,
	type CanonicalEvent,
	type HarnessStatus,
	type InvestigationWithRelations,
	isWorkflowLive,
	latestRun,
	type RunState,
	runState,
} from "@prismalens/contracts";
import {
	agentModelLabel,
	modelName,
	useAgentChoice,
} from "@/components/agent/agent-choice";
import { formatElapsed } from "@/lib/format-time";
import { runElapsed, type Timed } from "@/lib/run-elapsed";

/** One run as a thread lists it. */
export interface RunRef {
	id: string;
	status: string;
	kind: InvestigationWithRelations["kind"];
	title?: string | null;
	startedAt?: string | null;
	hasReport?: boolean;
	rootCause: string | null;
	error?: string | null;
	harness?: string | null;
	endReason?: string | null;
	awaitingApprovalAt?: string | null;
	createdAt: string;
	completedAt: string | null;
}

/** Which agent and model a run used: what it started with, else the current choice. */
export function useRunAgentModel(
	investigation: InvestigationWithRelations | null,
): { agent: string; model: string; id: string | null } {
	const { harnesses, effective, model } = useAgentChoice();
	if (investigation?.harness) {
		const harness = harnesses.find((h) => h.id === investigation.harness);
		return {
			agent: harness?.label ?? investigation.harness,
			model: modelName(harness, investigation.model) ?? "its default model",
			id: investigation.harness,
		};
	}
	return { ...agentModelLabel(effective, model), id: effective?.id ?? null };
}

/**
 * A run's level as it ran (#673 w21 ruling 2026-10-10): the level with the
 * agent's own mode name, or `X asked, ran in Y` when the agent ran another.
 * A run from before levels reads its #778 level, or the agent mode #808 set.
 */
export function runAccessLine(
	inv: Pick<
		InvestigationWithRelations,
		"agentMode" | "accessLevel" | "harness"
	>,
	harness: HarnessStatus | undefined,
): string | null {
	const modeId = inv.agentMode ?? null;
	const named = (id: string | null) =>
		(id && harness?.checked?.modes?.find((m) => m.id === id)?.name) || id;
	const asked = inv.accessLevel ?? undefined;
	if (!asked) return inv.agentMode ? `ran in ${named(inv.agentMode)}` : null;
	const label = ACCESS_LEVEL_LABEL[asked];
	// A #778 level id is not an agent mode: the label alone.
	return asked && modeId && modeId !== NO_MODE_KEY
		? `${label} (${named(modeId)})`
		: label;
}

/**
 * Seconds the live turn has taken: a resumed run counts from its follow-up's
 * first message, not from the run's start hours ago (#673 walk 4, QA-02).
 */
export function turnElapsed(
	run: Timed,
	events: ReadonlyArray<CanonicalEvent>,
	now: number | null,
): number {
	if (!isWorkflowLive(run.status) || now === null) return runElapsed(run, now);
	for (let i = events.length - 1; i >= 0; i--) {
		const e = events[i];
		if (e?.kind === "operator_message" && e.resumed)
			return Math.max(0, Math.round((now - new Date(e.ts).getTime()) / 1000));
	}
	return runElapsed(run, now);
}

/** Whether a run kept any timing; a seeded run has neither start nor end. */
export function runTimed(run: Timed): boolean {
	return !!run.startedAt || !!run.completedAt || isWorkflowLive(run.status);
}

/** N in `Run N`, counted among the thread's runs, Asks not counted (#811); `runs` is newest first. */
export function runNumber(
	runs: Pick<RunRef, "id" | "kind">[],
	id: string,
): number {
	const runsOnly = runs.filter((r) => r.kind !== "chat");
	const at = runsOnly.findIndex((r) => r.id === id);
	return at < 0 ? runsOnly.length + 1 : runsOnly.length - at;
}

/** The newest run when it started after `selected`, else null (#673 w27); `runs` are newest first. */
export function newerRunOf(runs: RunRef[], selected: string): RunRef | null {
	const [newest] = runs;
	const self = runs.find((r) => r.id === selected);
	return newest &&
		self &&
		newest.id !== selected &&
		new Date(newest.createdAt) > new Date(self.createdAt)
		? newest
		: null;
}

/** A thread's name (#673 w59, #811): an investigation is always `Run N`, a chat its first message. */
export function runName(runs: RunRef[], run: RunRef): string {
	if (run.kind === "chat") return run.title?.trim() || "Ask";
	return `Run ${runNumber(runs, run.id)}`;
}

export function refState(run: RunRef): RunState {
	return runState(run.status, { hasEvents: true });
}

/** A run's dot colour: live breathes, done ok, failed danger, stopped quiet. */
export function runDot(state: RunState): "live" | "ok" | "danger" | "quiet" {
	if (state === "done") return "ok";
	if (state === "failed") return "danger";
	if (state === "stopped") return "quiet";
	return "live";
}

export function elapsedWord(run: RunRef, now: number | null): string {
	const state = refState(run);
	if (state === "starting" || state === "working" || state === "stopping")
		return "Working";
	return runTimed(run) ? formatElapsed(runElapsed(run, now)) : "";
}

/** The run a conversation opens on with no run in the URL: its latest. */
export function openRun<
	R extends { createdAt: string | Date; kind?: string | null },
>(runs: readonly R[]): R | null {
	return latestRun({ investigations: runs });
}
