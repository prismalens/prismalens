// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { failureSource, failureWords } from "./failure-words";
import { harnessWords } from "./report-view";
import type { StopSource } from "./stop-causes";

const MAX = 200;
const NOT_RESUMED = /^Not resumed: /;
const SAYS = /[\p{L}\p{N}]/u;

/** The first line that says something: not blank, a bare bracket or an `Error:` heading. */
function firstWords(error: string | null | undefined): string {
	const lines = harnessWords(error ?? "")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => SAYS.test(l));
	return lines.find((l) => !/^(error|exception)[\s:]*$/i.test(l)) ?? "";
}

const cut = (line: string, max = MAX) =>
	line.length > max ? `${line.slice(0, max - 1)}…` : line;

/**
 * One sentence for a failed run, the same in the conversation, the report and
 * the overview (look ruling L47): the agent's own words, verbatim to their
 * first line, and what to do when there is something to say. A failure
 * PrismaLens itself named reads as a plain sentence, its raw text as `detail`.
 */
/** The run status line: a failure PrismaLens named carries what to do, as the conversation shows it. */
export function failureStatusLine(
	agent: string,
	error: string | null | undefined,
	hint?: string,
): string {
	const s = failureSentence(agent, error, hint);
	return s.detail && s.next ? `${s.said} ${s.next}` : s.said;
}

export function failureSentence(
	agent: string,
	error: string | null | undefined,
	/** The agent's sign-in line from its settings, so a signed-out run names the command. */
	hint?: string,
	/** The longest its words may run; a surface that scrolls passes Infinity. */
	max = MAX,
): {
	said: string;
	words: string | null;
	next?: string;
	detail?: string;
	/** Who raised it, which names the raw words under the sentence. */
	source?: StopSource;
} {
	const line = firstWords(error);
	if (!error || !line) {
		const none = failureWords(null);
		return { said: `${none.what} ${none.next}`, words: null };
	}
	const known = failureWords(error, agent, hint);
	if (known.ours || known.plain) {
		return {
			said: known.what,
			words: null,
			next: known.next,
			detail: cut(line),
			source: failureSource(known),
		};
	}
	// PrismaLens's own notice, never the agent's answer.
	if (NOT_RESUMED.test(line)) return { said: cut(line, max), words: null };
	const words = cut(line, max);
	return {
		said: `${agent} answered "${words}".`,
		words,
		next: known.next,
	};
}
