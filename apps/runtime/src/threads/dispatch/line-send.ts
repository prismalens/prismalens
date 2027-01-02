// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { OperatorMessageMode } from "@prismalens/wire";

/**
 * What a send finds in the line under its own id: the line still has a message sent again by a
 * sender that lost track of it, or that message is over and nothing is stored for it.
 */
export const sentAgain = (state: string): "has" | "over" =>
	state === "waiting" || state === "handed_over" ? "has" : "over";

/**
 * Whether the line stores a message: the thread works or its line holds something, or a limit's
 * resume is scheduled and the message waits for it. Otherwise the thread is free and the send starts it.
 */
export const storesMessage = (s: {
	/** The line takes what is sent to the thread now. */
	takes: boolean;
	mode: OperatorMessageMode;
	/** A provider's limit cut the last run and its resume is scheduled. */
	limitResumes: boolean;
}): boolean => s.takes || (s.mode === "queue" && s.limitResumes);

/**
 * Whether a Send now waits first in line instead of stopping the turn: an agent's does while the
 * line is held or another agent's Send now started the turn. A person's always stops it.
 */
export const waitsFirstInLine = (c: {
	byPerson: boolean;
	held: boolean;
	/** Another agent's Send now started the turn under way. */
	inAgentCutIn: boolean;
}): boolean => !c.byPerson && (c.held || c.inAgentCutIn);

/** What a message that waits is waiting for, as its sender is told. */
export type LineWait = "paused" | "question" | "cut_in" | "turn";

/** What a waiting message waits for; null once it no longer waits. */
export function waitsFor(w: {
	/** The line is held. */
	held: boolean;
	/** It was sent now. */
	sentNow: boolean;
	/** A question is open in the turn under way. */
	asking: boolean;
	/** An agent's Send now started the turn under way. */
	inAgentCutIn: boolean;
	/** It still waits now: the turn found may be its own, begun since it was read. */
	stillWaits: boolean;
}): LineWait | null {
	if (w.held) return "paused";
	if (!w.sentNow) return "turn";
	if (w.asking) return "question";
	if (!w.inAgentCutIn) return "turn";
	return w.stillWaits ? "cut_in" : null;
}
