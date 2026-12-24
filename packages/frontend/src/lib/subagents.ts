// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	SubagentState,
	SubagentSummary,
} from "@prismalens/contracts";

/** One sub-agent the agent started (#1025), at its latest state. */
export interface SubagentView {
	sessionId: string;
	/** The lane that started it: empty for the main agent. */
	parent: string[];
	title: string;
	task: string | null;
	state: SubagentState;
	canCancel: boolean;
	/** What it does now, in one line: the tool it last called. */
	step: string | null;
	startedAt: string;
	/** When it finished; null while it runs or when that is not known. */
	endedAt?: string | null;
	textCapped: boolean;
	/** No session of its own: folded from steps stamped with the tool call that started it. */
	fallback?: true;
}

/** Each sub-agent state in two words at most. */
export const SUBAGENT_WORD: Record<SubagentState, string> = {
	running: "Working",
	completed: "Done",
	failed: "Failed",
	cancelled: "Stopped",
};

const DELEGATE_TOOL = /^(task|agent|delegate)/i;

/** The lane an event belongs to: empty for the main agent's own. */
export function laneOf(e: CanonicalEvent): readonly string[] {
	return "path" in e ? e.path : [];
}

/** A step a sub-agent made, never the main agent's own (#1025). */
export function isSubagentStep(e: CanonicalEvent): boolean {
	return (
		(e.kind === "agent_step" || e.kind === "tool_result") &&
		laneOf(e).length > 0
	);
}

function stringArg(args: Record<string, unknown>, key: string): string | null {
	const v = args[key];
	return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Every sub-agent in the order it started. An agent that sends no sessions
 * stamps steps with the tool call that started the helper; those fold into one
 * view keyed by that call, its state read from the call's own result.
 */
export function deriveSubagents(
	events: readonly CanonicalEvent[],
	opts: { ended?: boolean } = {},
): SubagentView[] {
	const views = new Map<string, SubagentView>();
	const calls = new Map<
		string,
		{ name: string; args: Record<string, unknown>; at: string }
	>();
	const results = new Map<string, { ok: boolean; at: string }>();
	for (const e of events) {
		if (e.kind === "subagent") {
			const known = views.get(e.sessionId);
			const view: SubagentView = known ?? {
				sessionId: e.sessionId,
				parent: [...e.path],
				title: e.title ?? "Sub-agent",
				task: null,
				state: "running",
				canCancel: false,
				step: null,
				startedAt: e.ts,
				endedAt: null,
				textCapped: false,
			};
			if (known?.fallback) delete view.fallback;
			if (e.title) view.title = e.title;
			if (e.task) view.task = e.task;
			if (e.state) {
				if (e.state === "running") view.endedAt = null;
				else if (e.state !== known?.state || !view.endedAt) view.endedAt = e.ts;
				view.state = e.state;
			}
			if (e.canCancel !== undefined) view.canCancel = e.canCancel;
			if (e.step) view.step = e.step;
			if (e.textCapped) view.textCapped = true;
			views.set(e.sessionId, view);
		} else if (e.kind === "agent_step") {
			for (const c of e.toolCalls)
				if (DELEGATE_TOOL.test(c.name))
					calls.set(c.toolCallId, { name: c.name, args: c.args, at: e.ts });
		} else if (e.kind === "tool_result") {
			results.set(e.result.toolCallId, { ok: e.result.ok, at: e.ts });
		}
	}
	for (const e of events) {
		if (e.kind !== "agent_step" && e.kind !== "tool_result") continue;
		const lane = laneOf(e);
		// Each entry is a sub-agent; the event is the last one's own.
		lane.forEach((id, i) => {
			if (views.has(id) && !views.get(id)?.fallback) return;
			const own = i === lane.length - 1;
			const call = calls.get(id);
			const view: SubagentView = views.get(id) ?? {
				sessionId: id,
				parent: lane.slice(0, i),
				title:
					(call &&
						(stringArg(call.args, "description") ??
							stringArg(call.args, "name"))) ??
					(own ? e.label : null) ??
					call?.name ??
					"Sub-agent",
				task: call ? stringArg(call.args, "prompt") : null,
				state: "running",
				canCancel: false,
				step: null,
				startedAt: call?.at ?? e.ts,
				endedAt: null,
				textCapped: false,
				fallback: true,
			};
			if (own && e.kind === "agent_step") {
				const last = e.toolCalls[e.toolCalls.length - 1];
				if (last) view.step = last.name;
			}
			views.set(id, view);
		});
	}
	for (const view of Array.from(views.values())) {
		const result = results.get(view.sessionId);
		if (view.fallback && result) {
			view.state = result.ok ? "completed" : "failed";
			view.endedAt = result.at;
		}
		// A turn that ended took its sub-agents with it.
		if (opts.ended && view.state === "running") view.state = "cancelled";
	}
	return Array.from(views.values()).sort((a, b) =>
		a.startedAt.localeCompare(b.startedAt),
	);
}

/** One sub-agent's record as a thread's own: its steps in no lane, each helper it started in that helper's. */
export function subagentEvents(
	events: readonly CanonicalEvent[],
	sessionId: string,
): CanonicalEvent[] {
	return events.flatMap((e) => {
		if (
			e.kind !== "agent_step" &&
			e.kind !== "tool_result" &&
			e.kind !== "subagent"
		)
			return [];
		const at = e.path.indexOf(sessionId);
		return at < 0 ? [] : [{ ...e, path: e.path.slice(at + 1) }];
	});
}
