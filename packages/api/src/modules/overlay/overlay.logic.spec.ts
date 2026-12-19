// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { computeWindow } from "./overlay.logic.js";

describe("computeWindow", () => {
	it("anchors the look-back 24h before the earliest alert and ends at report time", () => {
		const t1 = new Date("2026-07-05T12:00:00Z");
		const t2 = new Date("2026-07-05T10:00:00Z"); // earliest
		const reportTime = new Date("2026-07-05T13:00:00Z");

		const w = computeWindow([t1, t2], reportTime);

		expect(w.start.toISOString()).toBe("2026-07-04T10:00:00.000Z");
		expect(w.end.toISOString()).toBe("2026-07-05T13:00:00.000Z");
	});

	it("falls back to the report time when there are no alert times", () => {
		const reportTime = new Date("2026-07-05T13:00:00Z");
		const w = computeWindow([], reportTime);
		expect(w.start.toISOString()).toBe("2026-07-04T13:00:00.000Z");
		expect(w.end.toISOString()).toBe("2026-07-05T13:00:00.000Z");
	});
});
