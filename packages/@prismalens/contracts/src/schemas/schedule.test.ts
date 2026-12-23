// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { ScheduleInputSchema } from "./schedule.js";

const input = {
	name: "Morning check",
	runbook: null,
	brief: "Look at the last 12 hours.",
	recurrence: { type: "cron", expr: "0 9 * * *", timezone: "UTC" },
	harness: "claude-code",
	model: null,
	effort: null,
	missedPolicy: "run_once",
	catchUpMinutes: 360,
};

describe("ScheduleInputSchema", () => {
	it("refuses a service subject instead of saving the schedule on nothing", () => {
		const parsed = ScheduleInputSchema.safeParse({
			...input,
			serviceId: "6f1c3a52-6a7e-4c1b-9d55-0d1f6e0f3b11",
		});
		expect(parsed.error?.issues.map((i) => [i.path, i.message])).toEqual([
			[["serviceId"], "Schedules no longer run on a service. Pick a project or none."],
		]);
	});

	it("accepts the null service an older client sends with a schedule on nothing", () => {
		expect(
			ScheduleInputSchema.safeParse({ ...input, serviceId: null }).data
				?.repositoryId,
		).toBeNull();
	});
});
