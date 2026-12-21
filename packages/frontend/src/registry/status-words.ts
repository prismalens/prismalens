// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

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
	Done: "The run finished its turn.",
	Settled: "Put away: by you, or after quiet days with nothing left to do.",
	Idle: "Nothing has run yet.",
};

/** The words not on the list, once each, in the order first seen. */
export function unlisted(words: readonly string[]): string[] {
	return [...new Set(words)].filter((w) => !Object.hasOwn(STATUS_WORDS, w));
}

/** A status word a caller overrode ("Failed: the agent exited") leads with its status: that part. */
export const leadWord = (text: string): string =>
	text.split(/[:,]\s/, 1)[0].trim();

/**
 * Words the kit Status draws today for other things (a PR, a check, a schedule run, a tab):
 * not thread statuses, and owed a ruling on whether they join the list or get their own (#1101).
 * The list only shrinks: `drift` fails a word here that nothing draws.
 */
export const STATUS_WORDS_OWED: readonly string[] = [
	"Agent is using this tab",
	"Branch is in a fork",
	"Closed",
	"Draft",
	"Failing",
	"Has a thread",
	"Merged",
	"Missed",
	"Missed 3 runs",
	"Missed many runs",
	"Needs attention",
	"Needs you",
	"Not started",
	"Nothing wrong found",
	"Open",
	"Paused",
	"Ran late at 00:20 after sleep",
	"Ready",
	"Removes a check",
	"Running now",
	"Skipped",
	"Skipped and paused",
	"Tests failed (2 of 38)",
	"Tests passed",
	"Tests passed (38)",
	"Two flaky tests in checkout; opened a fix.",
	"Unknown",
	"Usage limit",
	"Waiting to start",
];

/** Drawn words neither listed nor owed, and owed words nothing drew. */
export function drift(
	words: readonly string[],
	owed: readonly string[] = STATUS_WORDS_OWED,
): { unlisted: string[]; staleOwed: string[] } {
	return {
		unlisted: unlisted(words).filter((w) => !owed.includes(w)),
		staleOwed: owed.filter((w) => !words.includes(w)),
	};
}
