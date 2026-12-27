// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { recurrenceLine } from "./recurrence";

describe("recurrenceLine (#1024)", () => {
	it.each([
		[
			{ type: "cron" as const, expr: "0 9 * * 1-5", timezone: "UTC" },
			"0 9 * * 1-5 (UTC)",
		],
		[
			{
				type: "interval" as const,
				everyMinutes: 60,
				anchorAt: "2026-11-10T00:00:00.000Z",
			},
			"Every hour",
		],
		[
			{
				type: "interval" as const,
				everyMinutes: 1440,
				anchorAt: "2026-11-10T00:00:00.000Z",
			},
			"Every day",
		],
		[
			{
				type: "interval" as const,
				everyMinutes: 90,
				anchorAt: "2026-11-10T00:00:00.000Z",
			},
			"Every 90 minutes",
		],
		[null, "Runs only when started"],
	])("recurrenceLine for %j returns %s", (recurrence, expected) => {
		expect(recurrenceLine(recurrence)).toBe(expected);
	});
});
