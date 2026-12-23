// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { vi } from "vitest";

/**
 * Tries `check` until it passes, ending an `act` before each try. React commits nothing until an
 * `act` ends, so a wait inside one never sees data that arrives after it began.
 */
export function waitForUi(check: () => void): Promise<void> {
	return vi.waitFor(
		async () => {
			await act(async () => {});
			check();
		},
		{ timeout: 4_000 },
	);
}
