// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { Effect } from "effect";
import * as Work from "../../store/work.js";
import { SubagentSessions } from "./subagent-sessions.store.js";
import { ThreadEvents } from "./thread-events.store.js";

type LaneEvent = Extract<
	CanonicalEvent,
	{ kind: "agent_step" | "tool_result" }
>;
const inLane = (e: CanonicalEvent): e is LaneEvent =>
	e.kind === "agent_step" || e.kind === "tool_result";

/** Heads whose row is committed, per run, so repeat lane events never query (#1176 D16). */
const seenHeads = new Map<string, Set<string>>();
const SEEN_RUNS_MAX = 200;

function remember(threadId: string, head: string): void {
	let seen = seenHeads.get(threadId);
	if (!seen) {
		if (seenHeads.size >= SEEN_RUNS_MAX) seenHeads.clear();
		seen = new Set();
		seenHeads.set(threadId, seen);
	}
	seen.add(head);
}

function stringArg(args: Record<string, unknown>, key: string): string | null {
	const v = args[key];
	return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** The delegate call `head` names, as the step that made it wrote it. */
interface DelegateCall {
	name: string;
	args: Record<string, unknown>;
	at: string;
}
const callIn = (step: CanonicalEvent, head: string): DelegateCall | null => {
	if (step.kind !== "agent_step") return null;
	const call = step.toolCalls.find((t) => t.toolCallId === head);
	return call ? { name: call.name, args: call.args, at: step.ts } : null;
};

/** What the thread's record already says of the sub-agents a batch of events names. */
export interface SubagentFacts {
	/** The state of each that has a row. */
	states: ReadonlyMap<string, string>;
	/** The stored delegate call of each that has no row, where its step is stored. */
	calls: ReadonlyMap<string, DelegateCall>;
	/** Those of them that have sent an event about their own session. */
	reported: ReadonlySet<string>;
}

/** The lanes the events come in and the calls they answer: the sub-agents a batch may give or end a row. */
function named(threadId: string, events: readonly CanonicalEvent[]) {
	const seen = seenHeads.get(threadId);
	const heads = new Set<string>();
	const answered = new Set<string>();
	for (const e of events) {
		if (!inLane(e)) continue;
		for (const head of e.path) if (!seen?.has(head)) heads.add(head);
		if (e.kind === "tool_result") answered.add(e.result.toolCallId);
	}
	return { heads, answered };
}

const NOTHING: SubagentFacts = {
	states: new Map(),
	calls: new Map(),
	reported: new Set(),
};

/**
 * Reads what `subagentRows` needs to know, before the write: a search through the thread's
 * events for a delegate call is slow, and is run where it holds up no write. Events that
 * name no sub-agent read nothing.
 */
export const subagentFacts = (
	threadId: string,
	events: readonly CanonicalEvent[],
): Work.Read<SubagentFacts> => {
	const { heads, answered } = named(threadId, events);
	if (!heads.size && !answered.size) return Work.succeed(NOTHING);
	return Work.gen(function* () {
		const states = yield* SubagentSessions.states(threadId, [
			...heads,
			...answered,
		]);
		const calls = new Map<string, DelegateCall>();
		for (const head of heads) {
			if (states.has(head)) continue;
			const row = yield* ThreadEvents.stepNaming(threadId, head);
			if (!row) continue;
			try {
				const call = callIn(JSON.parse(row.event) as CanonicalEvent, head);
				if (call) calls.set(head, call);
			} catch {
				// A row that is not an event names no call: the lane's own label is used.
			}
		}
		const reported = new Set<string>();
		for (const sessionId of answered)
			if (
				states.get(sessionId) === "running" &&
				(yield* ThreadEvents.hasSession(threadId, sessionId))
			)
				reported.add(sessionId);
		return { states, calls, reported };
	});
};

/**
 * Keeps `subagent_sessions` in step with the events a batch newly stores (#1025). `batch` is
 * the whole batch in order and `stored` the places in it that are new: an event the thread
 * already held changed its rows when it was first stored.
 */
export const subagentRows = (
	threadId: string,
	batch: readonly CanonicalEvent[],
	stored: ReadonlySet<number>,
	facts: SubagentFacts,
): Work.Write<void> =>
	Work.gen(function* () {
		/** Sub-agents this batch gave a row, and those that spoke of their own session in it. */
		const opened = new Set<string>();
		const reported = new Set(facts.reported);
		const seen = seenHeads.get(threadId);
		for (const [at, e] of batch.entries()) {
			if (!stored.has(at)) continue;
			if (e.kind === "subagent") {
				reported.add(e.sessionId);
				yield* SubagentSessions.report(threadId, {
					sessionId: e.sessionId,
					// The event sits in the lane that started it: a nested child names its parent last.
					parent: e.path.at(-1),
					title: e.title,
					task: e.task,
					state: e.state,
					canCancel: e.canCancel,
					at: new Date(e.ts),
				});
				continue;
			}
			if (!inLane(e)) continue;
			for (const [depth, head] of e.path.entries()) {
				if (opened.has(head) || seen?.has(head)) continue;
				if (!facts.states.has(head)) {
					const call =
						facts.calls.get(head) ??
						batch
							.slice(0, at)
							.map((earlier) => callIn(earlier, head))
							.find((found) => found !== null);
					yield* SubagentSessions.open(threadId, {
						sessionId: head,
						parent: e.path[depth - 1],
						title: (
							(call &&
								(stringArg(call.args, "description") ??
									stringArg(call.args, "name"))) ??
							(depth === e.path.length - 1 ? e.label : null) ??
							call?.name ??
							"Sub-agent"
						).slice(0, 200),
						task: (call && stringArg(call.args, "prompt")) ?? "",
						startedAt: new Date(call?.at ?? e.ts),
					});
				}
				opened.add(head);
				// Remembered across batches only once the row is durable: a rollback leaves it to be made again.
				yield* Work.afterCommit(Effect.sync(() => remember(threadId, head)));
			}
			if (e.kind !== "tool_result") continue;
			// A delegate call's own result ends that call's row, unless the sub-agent ends by its own events.
			const sessionId = e.result.toolCallId;
			const running =
				opened.has(sessionId) || facts.states.get(sessionId) === "running";
			if (running && !reported.has(sessionId))
				yield* SubagentSessions.end(
					threadId,
					sessionId,
					e.result.ok ? "completed" : "failed",
					new Date(e.ts),
				);
		}
	});
