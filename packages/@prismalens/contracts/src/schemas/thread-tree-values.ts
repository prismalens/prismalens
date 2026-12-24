// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Zod-free, so the thread page reads these without loading a schema (#1130).

/**
 * A started thread's first prompt opens with this agent-only line; the transcript shows the
 * brief without it, the starter's name already linked above (#1101 - cat 10).
 */
export function startedByLine(
	name: string,
	link: string,
	reports: boolean,
): string {
	return `Started by ${name} (${link}). ${reports ? REPORTS : SILENT}`;
}

const REPORTS =
	"When you finish, your closing message goes to it by itself. Use pl_thread_send only for what it needs sooner.";
const SILENT =
	"If the brief asks you to report back, message it with pl_thread_send. Nothing is sent on your behalf.";

/** The brief without its started-by line, or the text as it was. */
export function withoutStartedByLine(text: string): string {
	const from = /^Started by .*? \(\/[^)\s]+\)\. /.exec(text);
	if (!from) return text;
	const rest = text.slice(from[0].length);
	const line = [REPORTS, SILENT].find((l) => rest.startsWith(l));
	return line ? rest.slice(line.length).replace(/^\n+/, "") : text;
}

/** A finished thread's report ends with this agent-only line; a reader has the thread's link in the row. */
export function readWholeLine(link: string): string {
	return `Read the whole thread with pl_thread_read: ${link}`;
}

/** A thread's words without that line, once for each report they hold. */
export function withoutReadWholeLine(text: string): string {
	return text.replace(
		/\n\nRead the whole thread with pl_thread_read: \/threads\/\S+(?=\n|$)/g,
		"",
	);
}

/** A sent message reached a running thread now (steer) or at its next pause, reopened an idle one, or waits for it to run. */
export const THREAD_MESSAGE_OUTCOMES = [
	"next_pause",
	"steered",
	"reopened",
	"waiting",
] as const;
export type ThreadMessageOutcome = (typeof THREAD_MESSAGE_OUTCOMES)[number];

/** Items one fix thread takes at most (#1176). */
export const FIX_BATCH_MAX = 5;

/** How a thread came to be started from another (#1176): an agent's start, a person's fork, side question or fix. */
export const STARTED_BY_VIAS = ["agent", "fork", "side", "fix"] as const;

/** At most this many repositories open in one thread. */
export const THREAD_ROOTS_MAX = 32;
