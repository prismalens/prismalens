// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { nextTimesText } from "./schedule-time";

const now = new Date("2026-12-26T12:00:00Z");

describe("nextTimesText", () => {
	it("says today once, then each new day once", () => {
		expect(
			nextTimesText(
				[
					"2026-12-26T21:00:00Z",
					"2026-12-26T22:00:00Z",
					"2026-12-28T09:00:00Z",
					"2026-12-28T10:00:00Z",
				],
				"UTC",
				now,
			),
		).toBe("Next: today 21:00, 22:00, Mon 28 Dec 09:00, 10:00");
	});

	it("reads the day and clock in the schedule's zone, not UTC", () => {
		expect(
			nextTimesText(["2026-12-26T20:00:00Z"], "Asia/Kolkata", now),
		).toBe("Next: Sun 27 Dec 01:30");
	});

	it("says when there is no time", () => {
		expect(nextTimesText([], "UTC", now)).toBe("No time in sight");
	});
});
