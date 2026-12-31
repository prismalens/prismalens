// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, vi } from "vitest";

/** happy-dom lays nothing out: gives every box a size in this file's tests, as a chart needs to draw. */
export function sizedBoxes(px = 600): void {
	beforeEach(() => {
		const sides = (
			["offsetWidth", "offsetHeight", "clientWidth", "clientHeight"] as const
		).map((side) =>
			vi.spyOn(HTMLElement.prototype, side, "get").mockReturnValue(px),
		);
		return () => {
			for (const s of sides) s.mockRestore();
		};
	});
}
