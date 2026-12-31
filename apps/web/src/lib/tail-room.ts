// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { compareKeys } from "@prismalens/wire";

/**
 * The room left under a transcript so that its end is reached with the sent message near
 * the top: none once the message and its reply fill the view.
 */
export function tailRoom(view: number, below: number): number {
	return Math.max(0, view - below);
}

/**
 * The row of the message just sent: the first of your messages that is not recorded yet,
 * or recorded after `lastBefore`, the last event shown when you sent. Rows are told apart
 * by event, as a row's own key changes while its turn does.
 */
export function sentRowIndex(
	rows: readonly { at: string | null; sent?: boolean }[],
	lastBefore: string | null,
): number {
	return rows.findIndex(
		(r) =>
			!!r.sent &&
			(r.at === null ||
				lastBefore === null ||
				compareKeys(r.at, lastBefore) > 0),
	);
}
