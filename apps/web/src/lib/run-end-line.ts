// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { failureLine, type RunFailure } from "@prismalens/contracts";
import { failureWords } from "./failure-words";
import { formatClock } from "./format-time";

/** What the end line needs to know of its thread (#673 w59, DESIGN §3). */
export interface EndLineRun {
	status: string;
}

/** The engine's stop: a cancelled turn ends with this error event. */
export function isStopMessage(message: string): boolean {
	return /^thread cancelled/i.test(message);
}

/**
 * How a message's turn ended.
 */
export function messageEndLine(
	message: string,
	at: string | null | undefined,
	failure?: Pick<RunFailure, "mode" | "window">,
	agent = "the agent",
): string {
	if (isStopMessage(message))
		return at ? `Stopped by you at ${formatClock(at)}` : "Stopped by you";
	// No status, "Internal error" or parser diagnostic reaches the line (#1101 cat 23 item 4).
	if (failure) return `${failureLine(failure, agent)}.`;
	const w = failureWords(message, agent);
	if (w.ours || w.plain) return w.next ? `${w.what} ${w.next}` : w.what;
	// An unknown stop still names one next step (#1101 cat 23).
	const what = w.what.replace(/\.$/, "");
	return /^the agent stopped/i.test(what)
		? `${what}. Reply to try again.`
		: `The agent stopped: ${what}. Reply to try again.`;
}
