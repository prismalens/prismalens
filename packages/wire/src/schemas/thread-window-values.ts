// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { FailureMode } from "./provider-failure.js";
import { failureLine } from "./provider-failure-values.js";
// Zod-free, so the shell reads these without loading a schema (#1130).
import type { CanonicalEvent, InterruptCause } from "./thread-run.js";
import { isOwnStop } from "./thread-stops-values.js";
import { withoutStartedByLine } from "./thread-tree-values.js";
import type { IndexAuthor, IndexEntry, RailMark } from "./thread-window.js";
import { authorOf, outcomeOf, partsOf } from "./transcript-fold.js";

/** Each turn's summary supersedes its previous status. A call proves a connection before the summary arrives. */
export function toolConnectionOf(event: CanonicalEvent) {
	if (event.kind === "harness_tool_call")
		return { turn: event.turn, connected: true };
	if (event.kind === "harness_tools")
		return {
			turn: event.turn,
			connected: event.connected || event.calls.length > 0,
		};
	return null;
}

// ---- identity and position ----

/** The key a stored row carries, from its columns. */
export function rowKey(branchId: string, seq: number): string {
	return `${branchId}:${seq}`;
}

/** An event's identity: `branch:seq`. */
export function eventKey(e: CanonicalEvent): string {
	return rowKey(e.branchId, e.seq);
}

/** A key's `(seq, branchId)`; the branch is everything before the last colon. */
export function parseEventKey(
	key: string,
): { branchId: string; seq: number } | null {
	const at = key.lastIndexOf(":");
	if (at <= 0) return null;
	// `Number("")` is 0: a missing sequence must not name event zero.
	const tail = key.slice(at + 1);
	if (!tail.trim()) return null;
	const seq = Number(tail);
	if (!Number.isInteger(seq)) return null;
	return { branchId: key.slice(0, at), seq };
}

/** Display order: `(seq, branchId)`, the order the record has always been read in. */
export function comparePosition(
	a: { seq: number; branchId: string },
	b: { seq: number; branchId: string },
): number {
	if (a.seq !== b.seq) return a.seq - b.seq;
	return a.branchId < b.branchId ? -1 : a.branchId > b.branchId ? 1 : 0;
}

export function compareKeys(a: string, b: string): number {
	const pa = parseEventKey(a);
	const pb = parseEventKey(b);
	if (!pa || !pb) return a < b ? -1 : a > b ? 1 : 0;
	return comparePosition(pa, pb);
}

/** Characters of a message's start the index keeps for the rail's preview. */
export const INDEX_PREVIEW_CHARS = 80;

const AUTH_FAILURE =
	/\b(api[ _-]?key|unauthori[sz]ed|authentication|invalid (?:x-)?api|401|revoked|credentials?)\b/i;

/** The error a Stop records: the turn ended as asked, so it is no break on the rail (#1101 cat 2). */
const STOP_ERROR = /^thread cancelled/i;

export function preview(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > INDEX_PREVIEW_CHARS
		? `${flat.slice(0, INDEX_PREVIEW_CHARS - 1)}…`
		: flat;
}

// Every surface names a cut through these three, so a new cause cannot read as a restart (#1334 L3).
/** What cut a turn, as the rail, the transcript and the dock name it; absent is a restart. */
export function interruptedLabel(
	cause: InterruptCause | null | undefined,
): string {
	const c = cause ?? "restart";
	switch (c) {
		case "restart":
			return "Interrupted by restart";
		case "agent_exit":
			return "Interrupted by agent exit";
		case "sign_in":
			return "Interrupted: sign-in needed";
		case "sleep":
			return "Interrupted by sleep";
		case "reopen":
			return "Interrupted: the conversation didn't reopen";
		case "provider":
			return "Interrupted: the provider refused the message";
		default:
			return c satisfies never;
	}
}

/** What cut a turn, as the clause after "interrupted when"; `agent` names the agent. */
export function interruptedWhen(
	cause: InterruptCause | null | undefined,
	agent = "its agent",
): string {
	const c = cause ?? "restart";
	switch (c) {
		case "restart":
			return "PrismaLens restarted";
		case "agent_exit":
			return `${agent} exited`;
		case "sign_in":
			return `${agent}'s sign-in expired`;
		case "sleep":
			return "the computer went to sleep";
		case "reopen":
			return `${agent} could not reopen the conversation`;
		case "provider":
			return `${agent}'s model provider refused the message`;
		default:
			return c satisfies never;
	}
}

/** `interruptedWhen` as a sentence start: "The computer went to sleep, not resumed". */
export function interruptedSentence(
	cause: InterruptCause | null | undefined,
	agent = "the agent",
): string {
	return capital(interruptedWhen(cause, agent));
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What happened at the moment a turn was cut, as a sentence start: "{…} at 18:41". */
export function interruptedAt(
	cause: InterruptCause | null | undefined,
	agent = "the agent",
): string {
	const c = cause ?? "restart";
	if (c === "restart") return "PrismaLens stopped";
	// The refusal's time is known, not when the sign-in lapsed.
	if (c === "sign_in") return `${capital(agent)} asked for a new sign-in`;
	return interruptedSentence(cause, agent);
}

/** The thread-status reason for a cut turn; a refused reopen never started, so it is not "mid-run". */
export function interruptedStatus(
	cause: InterruptCause | null | undefined,
): string {
	const c = cause ?? "restart";
	switch (c) {
		case "sign_in":
			return "Sign in again to resume";
		case "reopen":
			return "Conversation didn't reopen";
		case "provider":
			return "Provider refused the message";
		case "restart":
		case "agent_exit":
		case "sleep":
			return `${interruptedSentence(c)} mid-run`;
		default:
			return c satisfies never;
	}
}

/** The rail entry an event makes, or null: messages get a tick, breaks and products a mark. */
export function indexEntryOf(e: CanonicalEvent): IndexEntry | null {
	const key = eventKey(e);
	switch (e.kind) {
		case "operator_message":
			if (e.hidden) return null;
			if (e.via?.restart)
				return [
					key,
					"system",
					"restart",
					interruptedLabel(e.via.restart.cause),
					e.ts,
					e.via.restart.stoppedAt,
				];
			{
				const author = authorOf(e);
				// A delivery is read before the preview cuts it: no envelope reaches the rail.
				const parts = partsOf(e);
				const text = parts
					.filter((p) => author !== "you" || p.origin.kind === "person")
					.map((p) =>
						author === "system" && p.origin.kind === "app"
							? `${p.origin.name ?? "A connected app"}: ${p.text}`
							: p.text,
					)
					.join(" ");
				if (author === "thread" || author === "app")
					return [
						key,
						author,
						null,
						preview(
							`${parts[0]?.origin.name ?? (author === "app" ? "A connected app" : "A thread")}: ${withoutStartedByLine(text)}`,
						),
						e.ts,
						null,
					];
				if (author === "system") {
					const said = outcomeOf(e)?.title ?? text;
					return [key, "system", null, preview(said), e.ts, null];
				}
				return [key, "you", null, preview(text), e.ts, null];
			}
		case "agent_step": {
			if (e.path.length > 0 || !e.text.trim()) return null;
			return [key, "agent", null, preview(e.text), e.ts, null];
		}
		case "thread_message":
			return e.direction === "received"
				? [key, "thread", null, preview(e.text), e.ts, null]
				: null;
		case "compaction":
			return e.phase === "started"
				? null
				: [
						key,
						"system",
						"compaction",
						e.phase === "failed" ? "Compaction failed" : "Context compacted",
						e.ts,
						null,
					];
		// A stop's line is built from its classification, never the stored text, which
		// on older or seeded records is the agent's raw words ("(401)", parser codes).
		case "usage_limit": {
			const mode = e.mode ?? "usage_limit";
			const mark = stopMark(mode);
			return [
				key,
				"system",
				mark,
				failureLine({ mode, window: e.window }, e.agent),
				e.ts,
				mark === "usage_limit" ? (e.resetsAt ?? null) : (e.mode ?? null),
			];
		}
		case "provider_blocked":
			return [
				key,
				"system",
				stopMark(e.mode),
				failureLine({ mode: e.mode }, e.agent),
				e.ts,
				e.mode,
			];
		case "run_interrupted":
			return [key, "system", "restart", interruptedLabel(e.reason), e.ts, null];
		case "error": {
			// The interrupted mark beside it already says that PrismaLens stopped.
			if (STOP_ERROR.test(e.message) || isOwnStop(e.message)) return null;
			// A classified stop names itself; an unclassified one only says it was an error.
			const mode =
				e.failure?.mode ??
				(AUTH_FAILURE.test(e.message) ? ("key_rejected" as const) : undefined);
			return [
				key,
				"system",
				mode ? stopMark(mode) : "error",
				mode ? failureLine({ mode, window: e.failure?.window }) : "Error",
				e.ts,
				mode && mode !== "usage_limit" ? mode : null,
			];
		}
		case "resumed":
			return null;
		case "pull_request_linked":
			return [key, "system", "pr", preview(e.url), e.ts, null];
		default:
			return null;
	}
}

/** The rail mark a provider stop draws (#1101 categories 14 and 17). */
export function stopMark(mode: FailureMode): RailMark {
	switch (mode) {
		case "usage_limit":
			return "usage_limit";
		case "rate_limited":
		case "overloaded":
			return "rate_limit";
		case "key_rejected":
			return "auth";
		case "out_of_credit":
		case "spend_cap":
			return "blocked";
	}
}

/** The events a seed may carry: every range a `turn_set_aside` names stays out (#1334 L3-03). */
export function withoutSetAside<E extends CanonicalEvent>(
	events: readonly E[],
): E[] {
	const ranges = events.flatMap((e) =>
		e.kind === "turn_set_aside" ? [[e.fromSeq, e.throughSeq] as const] : [],
	);
	if (!ranges.length) return [...events];
	return events.filter(
		(e) => !ranges.some(([from, through]) => e.seq >= from && e.seq <= through),
	);
}

/** Who opens a turn, when the event does; null when it does not start one. */
export function turnAuthorOf(e: CanonicalEvent): IndexAuthor | null {
	if (e.kind === "operator_message") return authorOf(e);
	if (e.kind === "thread_message" && e.direction === "received")
		return "thread";
	return null;
}

/**
 * The earlier event an event belongs beside, by kind and id: a late tool result
 * joins its call, an answer its ask, a queue edit its message (#1101 cat 12).
 */
export function anchorRefOf(
	e: CanonicalEvent,
): { kind: "call" | "ask" | "queued"; id: string } | null {
	switch (e.kind) {
		case "tool_result":
			return { kind: "call", id: e.result.toolCallId };
		case "permission_answer":
		case "ask_closed":
			return { kind: "ask", id: e.askId };
		case "message_edited":
		case "message_withdrawn":
			return { kind: "queued", id: e.messageId };
		default:
			return null;
	}
}

/** The ids an event opens that later events anchor to. */
export function anchorIdsOf(
	e: CanonicalEvent,
): { kind: "call" | "ask" | "queued"; id: string }[] {
	switch (e.kind) {
		case "agent_step":
			return e.toolCalls.map((c) => ({
				kind: "call" as const,
				id: c.toolCallId,
			}));
		case "harness_tool_call":
			return e.callId ? [{ kind: "call", id: e.callId }] : [];
		case "permission_ask":
			return [{ kind: "ask", id: e.askId }];
		case "ask_opened":
			return [{ kind: "ask", id: e.ask.askId }];
		case "message_queued":
			return [{ kind: "queued", id: e.messageId }];
		default:
			return [];
	}
}

/**
 * Fold for a case-blind match, per code point, keeping where each folded unit
 * came from: `İ` lowercases to two units, and offsets must land in the original.
 */
export function foldWithMap(text: string): { folded: string; from: number[] } {
	let folded = "";
	const from: number[] = [];
	let i = 0;
	for (const ch of text) {
		// Case folding maps both sigma forms to σ; a lone `Σ` already lowercases to it.
		const low = ch.toLowerCase().replace("ς", "σ");
		folded += low;
		for (let u = 0; u < low.length; u++) from.push(i);
		i += ch.length;
	}
	from.push(text.length);
	return { folded, from };
}

/** Each occurrence of `q` in `text` as `[start, end)` in the original text; never overlapping. */
export function findOccurrences(
	text: string,
	q: string,
	opts: { caseSensitive?: boolean } = {},
): [number, number][] {
	if (!q) return [];
	const out: [number, number][] = [];
	if (opts.caseSensitive) {
		for (
			let at = text.indexOf(q);
			at !== -1;
			at = text.indexOf(q, at + q.length)
		)
			out.push([at, at + q.length]);
		return out;
	}
	// Per code point on both sides: a whole-string fold is context-dependent (final sigma).
	const needle = foldWithMap(q).folded;
	const { folded, from } = foldWithMap(text);
	for (
		let at = folded.indexOf(needle);
		at !== -1;
		at = folded.indexOf(needle, at + needle.length)
	) {
		const start = from[at] as number;
		const last = from[at + needle.length - 1] as number;
		// The end is past the original code point the match's last unit came from.
		const end = last + ((text.codePointAt(last) as number) > 0xffff ? 2 : 1);
		if (out.length && (out[out.length - 1] as [number, number])[1] > start)
			continue;
		out.push([start, end]);
	}
	return out;
}
