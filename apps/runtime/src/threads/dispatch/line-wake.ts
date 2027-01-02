// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { isWorkflowTerminal } from "@prismalens/wire";
import type { ItemOpening } from "../queue/run-queue.js";
import { CHECKOUT_BUSY } from "./checkout-lease.js";
import { FOLDER_BUSY } from "./folder-lock.js";
import { STILL_FINISHING } from "./job-store.js";

/** What let a thread's line go on. */
export interface LineCause {
	/** A person sent a message now: it goes past a provider stop. */
	person?: boolean;
	/** They changed the line. */
	typed?: boolean;
	/** They sent a message into it: it goes past a failed run. */
	sent?: boolean;
	/** Its run just failed, so the line waits for a person. */
	failed?: boolean;
	/** They pressed Retry on a failed run, so the hold that failure put on the line ends. */
	retry?: boolean;
}

/** Whether nothing runs on the thread, so its line may start a run: it ended, or it is between two runs. */
export const lineIdle = (status: string, between: boolean): boolean =>
	between || isWorkflowTerminal(status);

/**
 * Whether a provider stop keeps the line waiting: only the stop's own resume or a person starts the
 * thread. A message the person sent since goes past a stop that no resume is scheduled for.
 */
export const waitsForProvider = (p: {
	person: boolean;
	stopped: boolean;
	/** A message the person sent since the last run ended waits. */
	released: boolean;
	/** The stop's resume is scheduled. */
	resumes: boolean;
}): boolean => !p.person && p.stopped && !(p.released && !p.resumes);

export type LineStart =
	/** Nobody is told more by starting a failed thread again: the line is held for a person. */
	| { start: false }
	| {
			start: true;
			/** A person asked for this run, so it goes past what holds the line. */
			pressed: boolean;
			retry: boolean;
	  };

/** Whether the line's first message opens a run on an idle thread. */
export function lineStart(l: {
	status: string;
	by: LineCause;
	released: boolean;
	/** The first message is a person's Send now that no Stop has held since. */
	sentNowByPerson: boolean;
}): LineStart {
	// A Send now pressed while the last run still closed starts here, not at the press.
	const pressed = !!l.by.person || (!l.by.failed && l.sentNowByPerson);
	if ((l.status === "failed" || l.by.failed) && !pressed && !l.released)
		return { start: false };
	return {
		start: true,
		pressed: pressed || !!l.by.typed || l.released,
		retry: !!l.by.retry,
	};
}

/**
 * What the person picked for the run the line opens: the newest pick among what waits. What was
 * picked with Retry is newer than what the messages behind it were sent with.
 */
export const opensWith = (o: {
	retry: boolean;
	first: ItemOpening | undefined;
	/** What each waiting message was sent with, in the line's order. */
	waiting: (ItemOpening | undefined)[];
}): ItemOpening | undefined =>
	(o.retry && o.first) || o.waiting.filter((p) => p !== undefined).at(-1);

/** These refusals clear by themselves; anything else needs a person. */
const PASSES: readonly string[] = [FOLDER_BUSY, CHECKOUT_BUSY, STILL_FINISHING];

/**
 * What a refused start leaves: the line waits for the next beat, or it is held for a person, and a
 * thread between two runs fails with the refusal.
 */
export const afterRefusedStart = (
	message: string,
	between: boolean,
): "wait" | "hold" | "hold_and_fail" =>
	PASSES.includes(message) ? "wait" : between ? "hold_and_fail" : "hold";
