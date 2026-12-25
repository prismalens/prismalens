// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	failureLine,
	type RunFailure,
	type StoppedBy,
} from "@prismalens/contracts";
import { failureWords } from "./failure-words";
import { formatClock } from "./format-time";
import { stoppedWords } from "./stopped-by";

/** What the end line needs to know of its thread (#673 w59, DESIGN §3). */
export interface EndLineRun {
	kind?: string | null;
	status: string;
	/** A reportless stopped or failed investigation whose session reopens. */
	continuable?: boolean;
}

/** A Stop's own end: of a running turn, or of a follow-up that hadn't started. */
export function isStopMessage(message: string): boolean {
	return /^(investigation cancelled|stopped before the follow-up started|stopped; no run held the follow-up)/i.test(
		message,
	);
}

/** Who stopped it and when; `stoppedWords` leads, so a link can take its place. */
export const stoppedAt = (
	at: string | null | undefined,
	by?: StoppedBy,
): string => `${stoppedWords(by)}${at ? ` at ${formatClock(at)}` : ""}`;

/** What the box can do next, said under the end line; null when there is nothing to add. */
export function endHint(run: EndLineRun): string | null {
	if (run.kind === "chat") return null;
	if (run.status === "cancelled")
		return run.continuable
			? "Continue to finish the report, or ask about what it found."
			: null;
	if (run.status === "failed")
		return run.continuable
			? "Retry the run, or ask about the failure."
			: "Start a new run.";
	return null;
}

/**
 * How a message ended when the thread's standing did not change with it: a
 * follow-up on a reported investigation, or a chat's turn.
 */
export function messageEndLine(
	message: string,
	at: string | null | undefined,
	failure?: Pick<RunFailure, "mode" | "window">,
	agent = "the agent",
	stoppedBy?: StoppedBy,
): string {
	if (isStopMessage(message)) return stoppedAt(at, stoppedBy);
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
