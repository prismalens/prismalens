// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What one attention event does on this tab (#1101 category 4): a toast, a system
 * notification, a sound, or nothing. Pure, so the rules have tests.
 */
import {
	type AttentionEvent,
	type AttentionKind,
	type AttentionThread,
	FAILURE_MODES,
	HARNESS_DATA_NOTE,
	HOST_STOPS,
	threadNoticeBody,
} from "@prismalens/contracts";
import { MARKS } from "@/components/kit/marks";
import { statusWord } from "@/components/kit/Status";
import { failureLine, failureWords } from "@/lib/failure-words";
import { formatClock } from "@/lib/format-time";
import { plainError } from "@/lib/get-error-message";
import { plainExcerpt } from "@/lib/inbound-rows";
import { stopRowWords } from "@/lib/provider-stop";
import { stopCause } from "@/lib/stop-causes";

export {
	type Decision,
	decideAttention as decide,
	type TabFacts,
} from "@prismalens/contracts";

/** Why a run failed, in words: the report's cause, the recorded error, how it ended, or its last answer. */
export function failedCause(t: AttentionEvent["thread"]): string {
	if (t.cause) return t.cause;
	if (t.error) return failureLine(failureWords(plainError(t.error)));
	if (t.endReason === "interrupted") return "A restart cut the run off.";
	if (t.endReason === "limited") return "It stopped at a usage limit.";
	if (t.endReason === "blocked") return "The provider refused the run.";
	return t.answer ?? "It stopped before it said anything.";
}

// The app's own status words, so an event says Done where the thread says Done.
const KIND_WORD: Record<AttentionKind, string> = {
	needs_you: "Needs you",
	limited: statusWord("limited"),
	blocked: statusWord("blocked"),
	failed: statusWord("failed"),
	finished: statusWord("done"),
	started: "Started",
};

/**
 * A card's plain words (#1101 cat 3): no fenced code, no JSON payload and no PrismaLens
 * data note, which only an agent reads.
 */
export function cardExcerpt(text: string): string {
	return plainExcerpt(
		text
			.replace(/```[\s\S]*?(?:```|$)/g, " ")
			.split(HARNESS_DATA_NOTE)
			.join(" "),
	)
		.replace(/\s*(?:\bjson\b\s*)?[{[]\s*"[\s\S]*$/i, "")
		.replace(/[\s:;,]+$/, "")
		.trim();
}

/** The event's one word and its detail line. */
export function eventWords(
	e: AttentionEvent,
	clock: (at: string) => string = formatClock,
): { word: string; detail: string | null } {
	const t = e.thread;
	switch (e.kind) {
		case "blocked": {
			const host = HOST_STOPS.find((h) => h === e.detail);
			if (host)
				return { word: statusWord("blocked"), detail: stopCause(host).name };
			if (!FAILURE_MODES.some((m) => m === e.detail))
				return { word: statusWord("blocked"), detail: null };
			return stopEventWords(e, clock);
		}
		case "limited":
			return stopEventWords(e, clock);
		case "needs_you":
			return { word: KIND_WORD.needs_you, detail: e.detail };
		case "failed":
			return { word: KIND_WORD.failed, detail: failedCause(t) };
		case "finished":
			return {
				word:
					(e.status ?? t.status) === "stopped"
						? statusWord("stopped")
						: KIND_WORD.finished,
				// A card quotes plain words: no Markdown marks or paths (#1105).
				detail:
					cardExcerpt(
						(t.incident ? (t.cause ?? t.answer) : (t.answer ?? t.cause)) ?? "",
					) || "No written answer",
			};
		case "started":
			return {
				word: e.detail === "scheduled" ? "Scheduled run" : "Started by alert",
				detail:
					(t.answer && cardExcerpt(t.answer)) ||
					(e.detail === "scheduled"
						? "It ran on its schedule."
						: "An alert started it."),
			};
	}
}

/** A provider stop's words; with no mode it reads as a usage limit. */
function stopEventWords(
	e: AttentionEvent,
	clock: (at: string) => string,
): { word: string; detail: string | null } {
	// The server types the detail; a list check keeps the schema library off the first paint.
	const mode = FAILURE_MODES.find((m) => m === e.detail);
	const w = stopRowWords(
		{ ...(mode ? { mode } : {}), resetsAt: e.resetsAt },
		clock,
	);
	return { word: w.word, detail: w.detail };
}

/** A thread's name on a card or notification; never "Untitled thread" (#1101). */
export function threadName(
	t: Pick<AttentionThread, "title" | "startedBy" | "incident" | "kind">,
): string {
	const title = t.title?.trim();
	if (title) return title;
	if (t.incident?.number) return `Incident #${t.incident.number}`;
	if (t.startedBy?.title?.trim())
		return `${MARKS.startedBy.words.agent} ${t.startedBy.title.trim()}`;
	return t.kind === "chat" ? "Chat" : "Report";
}

export function notificationText(
	e: Pick<AttentionEvent, "kind" | "status" | "thread">,
	_clock?: (at: string) => string,
): { title: string; body: string } {
	return {
		title: "PrismaLens",
		body: threadNoticeBody(e.kind, e.status ?? e.thread.status),
	};
}
