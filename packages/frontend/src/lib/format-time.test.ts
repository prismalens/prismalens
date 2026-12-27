// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("formatComingClock over a clock change", () => {
	// New York moves 2026-03-08 02:00 to 03:00, so that day has 23 hours.
	const zone = process.env.TZ;
	let format: typeof import("./format-time").formatComingClock;
	beforeAll(async () => {
		process.env.TZ = "America/New_York";
		vi.resetModules();
		format = (await import("./format-time")).formatComingClock;
	});
	afterAll(() => {
		if (zone === undefined) delete process.env.TZ;
		else process.env.TZ = zone;
	});
	const day = (d: number) =>
		new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(
			new Date(2026, 2, d, 12),
		);

	it("runs in that zone: local 02:30 on the change day does not exist", () => {
		expect(new Date(2026, 2, 8, 2, 30).getHours()).toBe(3);
	});

	it("names the day for a time just after the next midnight, on the short day and the one before", () => {
		expect(
			format(new Date(2026, 2, 9, 0, 30), new Date(2026, 2, 8, 12).getTime()),
		).toBe(`${day(9)} 00:30`);
		expect(
			format(new Date(2026, 2, 8, 0, 30), new Date(2026, 2, 7, 12).getTime()),
		).toBe(`${day(8)} 00:30`);
	});

	it("names no day for a time later the same day", () => {
		expect(
			format(new Date(2026, 2, 8, 23, 30), new Date(2026, 2, 8, 0, 5).getTime()),
		).toBe("23:30");
	});
});
