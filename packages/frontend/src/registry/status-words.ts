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
