// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CronPause, ScheduledItem } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { stoppedLine } from "./stopped-items";

const cron = (paused: CronPause | null): ScheduledItem => ({
	type: "cron",
	job: {
		id: "job-1",
		name: "memory",
		schedule: "0 * * * *",
		recurrence: { type: "cron", expr: "0 * * * *", timezone: "UTC" },
		missedPolicy: "run_once",
		prompt: "Check memory",
		recurring: true,
		createdBy: "user",
		skipIfBusy: false,
		paused,
		next: null,
		expires: null,
		pending: false,
		lastFiredAt: null,
		skipped: 0,
		createdAt: "2026-11-17T10:00:00.000Z",
	},
});
const wake = (paused: boolean): ScheduledItem => ({
	type: "wake",
	id: "wake-1",
	at: "2026-11-17T11:00:00.000Z",
	reason: "look again",
	paused,
});
const pr = (paused: boolean): ScheduledItem => ({
	type: "pr",
	subscriptionId: "sub-1",
	prId: "pr-1",
	url: "https://github.com/acme/shop/pull/1",
	createdBy: "user",
	lastDeliveredAt: null,
	paused,
});

describe("stoppedLine", () => {
	it.each<[string, ScheduledItem[]]>([
		["1 schedule paused", [cron("stopped")]],
		[
			"2 schedules and 1 pull request watch paused",
			[pr(true), cron("stopped"), cron("stopped")],
		],
		[
			"1 schedule, 2 pull request watches, and 1 wake paused",
			[wake(true), pr(true), cron("stopped"), pr(true)],
		],
		["2 wakes paused", [wake(true), wake(true)]],
	])("says %s", (line, items) => {
		expect(stoppedLine(items)).toBe(line);
	});

	it("counts only what a Stop paused", () => {
		expect(
			stoppedLine([
				cron("stopped"),
				cron("paused"),
				cron(null),
				wake(false),
				pr(false),
			]),
		).toBe("1 schedule paused");
	});

	it.each<[string, ScheduledItem[]]>([
		["there are no items", []],
		[
			"nothing was paused by a Stop",
			[cron("paused"), cron(null), wake(false), pr(false)],
		],
	])("is null when %s", (_when, items) => {
		expect(stoppedLine(items)).toBeNull();
	});
});

describe("several wakes of one agent", () => {
	it("counts each of three paused wakes", () => {
		expect(stoppedLine([wake(true), wake(true), wake(true)])).toBe(
			"3 wakes paused",
		);
	});
});
