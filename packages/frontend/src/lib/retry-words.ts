// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RetrySends } from "@prismalens/contracts";

const thenRest = (waiting: number) =>
	waiting
		? `, then the ${waiting === 1 ? "one that waits" : `${waiting} that wait`}`
		: "";

/**
 * What a failed run's Retry says it does: only a message its agent gave no sign of reading goes
 * again. `waiting`: how many messages wait, which go on after it, one turn each.
 */
export const RETRY_WORDS = {
	again: {
		label: () => "Retry",
		short: "Retry",
		hint: (waiting) =>
			waiting
				? `Sends "Try that again"${thenRest(waiting)}`
				: 'Sends "Try that again."',
	},
	unread: {
		label: () => "Send it again",
		short: "Send again",
		hint: (waiting) => `Sends the message below again${thenRest(waiting)}`,
	},
	waiting: {
		label: (waiting) =>
			waiting > 1
				? `Send the ${waiting} waiting messages`
				: "Send the waiting message",
		short: "Send next",
		hint: (waiting) =>
			waiting > 1 ? "Sends them on, one turn each" : "Starts a turn with it",
	},
} as const satisfies Record<
	RetrySends | "again",
	{
		label: (waiting: number) => string;
		short: string;
		hint: (waiting: number) => string;
	}
>;
