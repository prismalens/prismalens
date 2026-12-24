// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";

const PAUSE_MS = 20;
const TRIES = 200;

/**
 * Tries `check` until it passes, for about four seconds. React commits nothing until an `act` ends,
 * so each pause is an `act` of its own: an update that lands in it is drawn before the next try.
 */
export async function waitForUi(check: () => void): Promise<void> {
	// Counted, not timed: a test may hold Date still.
	for (let left = TRIES; ; left--) {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
		});
		try {
			return check();
		} catch (error) {
			if (left <= 1) throw error;
		}
	}
}
