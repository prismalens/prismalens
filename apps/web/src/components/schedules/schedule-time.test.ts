// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { dayText, nextTimesText } from "./schedule-time";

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

describe("dayText", () => {
	const today = new Date(2026, 0, 1, 12, 0);
	const at = (year: number, month: number, day: number, hour: number) =>
		new Date(year, month - 1, day, hour).toISOString();

	it.each([
		["this day", at(2026, 1, 1, 0), "Today"],
		["the day before, across a year", at(2025, 12, 31, 23), "Yesterday"],
		["an older day of another year", at(2025, 12, 30, 9), "Tue, 30 Dec 2025"],
		["another day of this year", at(2026, 3, 2, 9), "Mon 2 Mar"],
	])("names %s", (_, iso, words) => {
		expect(dayText(iso, today)).toBe(words);
	});
});
