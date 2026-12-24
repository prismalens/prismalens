// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { StatusKind } from "@/components/kit/Status";

/**
 * Every word the app may show as a thread's status, with what it means: one vocabulary
 * everywhere (#1101). The gallery's ARIA spec fails on a status word drawn that is not here.
 */
export const STATUS_WORDS: Readonly<Record<string, string>> = {
	"Approval needed": "An agent waits for you to allow a tool call.",
	Approval: "The row's short word for Approval needed.",
	Question: "An agent waits for your answer to a question.",
	Blocked:
		"The run cannot go on until you fix something: a key, credit, a cap or a stop cause.",
	Failed: "The run ended in an error; it needs you until you have seen it.",
	Interrupted:
		"PrismaLens's own restart cut the run off; it resumes or waits for you.",
	Working: "An agent is running a turn now.",
	Limited:
		"A usage limit stopped the run; it resumes at the reset when it can, else it needs you.",
	Waiting:
		"The run is parked on a PR watch, a schedule or a wake time, and will go on by itself.",
	Stopped: "You stopped the run.",
	Paused: "Messages wait for the agent until you press Resume or send one.",
	Done: "The run finished its turn.",
	Settled: "Put away: by you, or after quiet days with nothing left to do.",
	Idle: "Nothing has run yet.",
};

/** The words not on the list, once each, in the order first seen. */
export function unlisted(words: readonly string[]): string[] {
	return [...new Set(words)].filter((w) => !Object.hasOwn(STATUS_WORDS, w));
}

/** Which list a drawn status word is checked against; the kit Status says it (`vocab`). */
export type StatusVocab = "thread" | "event" | "pr" | "check" | "run" | "tab";

type VocabWords = Readonly<Record<string, { kind: StatusKind; means: string }>>;

/**
 * The other things the kit Status draws, each its own list (#1101): a word gives its
 * shape and colour through `kind`, and a drawn word leads with one, its detail after.
 * An event says a thread's own words, plus these.
 */
export const STATUS_VOCABS: {
	readonly [V in Exclude<StatusVocab, "thread">]: VocabWords;
} = {
	event: {
		"Needs you": {
			kind: "approval",
			means: "A thread asked you something or waits on you.",
		},
		Started: { kind: "working", means: "A thread started a run." },
		"Scheduled run": {
			kind: "working",
			means: "A schedule started a thread's run.",
		},
	},
	pr: {
		Ready: {
			kind: "done",
			means: "Checks pass and reviews approve: it can merge.",
		},
		Open: {
			kind: "idle",
			means: "Open, with nothing yet to say about checks or reviews.",
		},
		Draft: { kind: "idle", means: "A draft: not asking for review." },
		"Needs attention": {
			kind: "question",
			means: "A review asks for changes, or a conflict needs you.",
		},
		Failing: { kind: "failed", means: "A required check fails." },
		Merged: { kind: "settled", means: "Merged into its base." },
		Closed: { kind: "settled", means: "Closed without merging." },
		Unknown: { kind: "idle", means: "Its host did not say its state." },
	},
	check: {
		"Tests running": {
			kind: "working",
			means: "The turn's last test command is still running.",
		},
		"Tests passed": {
			kind: "done",
			means: "The turn's last test command passed; the count follows.",
		},
		"Tests failed": {
			kind: "failed",
			means: "The turn's last test command failed; the counts follow.",
		},
		Removes: {
			kind: "blocked",
			means: "The turn removes checks a change was held to; how many follows.",
		},
	},
	run: {
		Started: {
			kind: "idle",
			means: "The slot started a run that has no record yet.",
		},
		"Waiting to start": {
			kind: "waiting",
			means: "The run is queued behind its agent.",
		},
		"Running now": { kind: "working", means: "The run is going." },
		"Nothing wrong found": {
			kind: "done",
			means: "The run finished without an answer to show.",
		},
		Done: {
			kind: "done",
			means: "The run finished; its answer's first line follows.",
		},
		Failed: {
			kind: "failed",
			means: "The run ended in an error; its cause follows.",
		},
		Stopped: { kind: "stopped", means: "Someone stopped the run." },
		"Usage limit": {
			kind: "limited",
			means: "The run waits on its agent's usage limit; the reset follows.",
		},
		Missed: {
			kind: "idle",
			means: "The slot passed while PrismaLens could not run it; why follows.",
		},
		Skipped: {
			kind: "idle",
			means: "The slot was passed over on purpose; why follows.",
		},
		"Skipped and paused": {
			kind: "blocked",
			means: "The schedule paused itself, as what it reads changed.",
		},
		"Not started": {
			kind: "idle",
			means: "PrismaLens was too busy to start the run in time.",
		},
		Paused: { kind: "idle", means: "The schedule is paused." },
		"No runs yet": {
			kind: "idle",
			means: "The schedule has not had a slot yet.",
		},
	},
	tab: {
		"Agent is using this tab": {
			kind: "working",
			means: "An agent drives the tab: between actions it rests idle.",
		},
	},
};

const wordsOf = (vocab: StatusVocab): readonly string[] =>
	vocab === "thread"
		? Object.keys(STATUS_WORDS)
		: vocab === "event"
			? [...Object.keys(STATUS_WORDS), ...Object.keys(STATUS_VOCABS.event)]
			: Object.keys(STATUS_VOCABS[vocab]);

/** The longest word of the vocabulary the text leads with, whole or before its detail; else null. */
export function leadingWord(vocab: StatusVocab, text: string): string | null {
	const t = text.trim();
	return (
		wordsOf(vocab)
			.filter(
				(w) =>
					t === w ||
					([" ", ":", ","].includes(t.charAt(w.length)) && t.startsWith(w)),
			)
			.sort((a, b) => b.length - a.length)[0] ?? null
	);
}

/** Each drawn word not led by its own vocabulary's word, as "vocab: text", once. */
export function drift(
	drawn: readonly (readonly [StatusVocab, string])[],
): string[] {
	return [
		...new Set(
			drawn
				.filter(([v, t]) => leadingWord(v, t) === null)
				.map(([v, t]) => `${v}: ${t.trim()}`),
		),
	];
}
