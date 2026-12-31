// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, describe, expect, it, vi } from "vitest";
import { cronTools } from "../../transport/gateway/tools/cron.js";
import { PrSubscriptionsService } from "../../threads/pr-subscriptions/pr-subscriptions.service.js";
import { CronService, cronScheduleError, cronView } from "./cron.service.js";
import { startService, stopService } from "../../../test/support/running.js";

afterEach(() => vi.useRealTimers());

const NOW = new Date("2026-11-11T12:00:00Z");

describe("cron seams (#1024 surface F)", () => {
	it("Given four fields, Then the schedule is refused with the five-field message; Given Feb 30, Then it never runs", () => {
		expect(cronScheduleError("0 9 * *", NOW)).toBe(
			"A cron expression has five fields: minute, hour, day of month, month, day of week.",
		);
		expect(cronScheduleError("0 9 30 2 *", NOW)).toBe("This cron expression never runs.");
	});

	it("Given an unreadable minute, Then the refusal carries the parser's reason", () => {
		expect(cronScheduleError("61 9 * * *", NOW)).toBe(
			"Not a cron expression PrismaLens can read: CronPattern: Invalid value for minute: 61",
		);
	});

	it("Given a minimum gap, Then fires exactly that far apart pass and closer ones are refused with it", () => {
		expect(cronScheduleError(" */5 * * * * ", NOW)).toBeNull();
		expect(cronScheduleError("*/4 * * * *", NOW)).toBe("Times must be at least 5 minutes apart.");
		expect(cronScheduleError("*/20 * * * *", NOW, 20)).toBeNull();
		expect(cronScheduleError("*/20 * * * *", NOW, 21)).toBe(
			"Times must be at least 21 minutes apart.",
		);
	});

	it("Given fires that come close only at New Year, Then only the 200 fires after the supplied time are checked", () => {
		const closeAtNewYear = "0,59 0,23 1-31/2 1,3,5,7,10,12 *";
		vi.setSystemTime(new Date("2026-01-02T12:00:00Z"));
		// Local times, as the check is. 31 Dec 23:59 and 1 Jan 00:00 are fires 200 and 201, then 199 and 200.
		expect(cronScheduleError(closeAtNewYear, new Date(2026, 4, 28, 12))).toBeNull();
		expect(cronScheduleError(closeAtNewYear, new Date(2026, 4, 29, 0, 30))).toBe(
			"Times must be at least 5 minutes apart.",
		);
	});

	it("Given a thread that is gone, When pl_cron_create runs, Then it is refused as invalid input with next 'Finish without a cron job.'", async () => {
		const svc = new CronService(
			{ thread: { findUnique: vi.fn().mockResolvedValue(null) } } as never,
			{} as never,
		);
		expect(await svc.create("gone", { schedule: "0 9 * * *", prompt: "Check", recurring: true }, NOW)).toEqual({
			error: "This thread is gone.",
			code: "invalid_input",
			next: "Finish without a cron job.",
		});
	});

	it("Given a fired one-shot job, Then its view has no next fire and no expiry", () => {
		const created = new Date("2026-11-10T09:00:00Z");
		expect(
			cronView({
				id: "j1",
				threadId: "t1",
				name: "once",
				schedule: "0 9 * * *",
				recurrence: null,
				missedPolicy: "run_once",
				prompt: "Check",
				recurring: false,
				nextAt: null,
				expiresAt: null,
				lastFiredAt: created,
				pendingSince: null,
				skipped: 0,
				createdBy: "agent",
				skipIfBusy: false,
				pausedAt: null,
				stoppedAt: null,
				createdAt: created,
			}),
		).toEqual({
			id: "j1",
			name: "once",
			schedule: "0 9 * * *",
			recurrence: { type: "cron", expr: "0 9 * * *", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
			missedPolicy: "run_once",
			prompt: "Check",
			recurring: false,
			createdBy: "agent",
			skipIfBusy: false,
			paused: null,
			next: null,
			expires: null,
			pending: false,
			lastFiredAt: created.toISOString(),
			skipped: 0,
			createdAt: created.toISOString(),
		});
	});

	it("Given a refused create, When pl_cron_create runs, Then the tool fails with the service's code, message and next", async () => {
		const create = cronTools({
			create: vi.fn().mockResolvedValue({
				error: "This thread already has 3 cron jobs.",
				code: "limit_reached",
				next: "Delete one with `pl_cron_delete`.",
			}),
			list: vi.fn(),
			remove: vi.fn(),
		}).find((t) => t.name === "pl_cron_create");
		if (!create) throw new Error("pl_cron_create is not served");
		const r = await create.run(create.input.parse({ schedule: "0 9 * * *", prompt: "Check" }), {
			runId: "t1",
			signal: new AbortController().signal,
		});
		expect(r).toEqual({
			failure: {
				error: "limit_reached",
				message: "This thread already has 3 cron jobs.",
				next: "Delete one with `pl_cron_delete`.",
			},
		});
	});

	it("When the cron and PR status services start, Then each runs its pass on its beat; When they stop, Then the passes stop", async () => {
		vi.useFakeTimers();
		const cron = new CronService({} as never, {} as never);
		const subs = new PrSubscriptionsService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ onEventsAppended: vi.fn() } as never,
			{} as never,
		);
		const cronTick = vi.spyOn(cron, "tick").mockResolvedValue(undefined);
		const subsTick = vi.spyOn(subs, "tick").mockResolvedValue(undefined);
		await startService(cron);
		await startService(subs);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(cronTick).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(119_000);
		expect(cronTick).toHaveBeenCalledTimes(5);
		expect(subsTick).toHaveBeenCalledTimes(1);
		await stopService(cron);
		await stopService(subs);
		await vi.advanceTimersByTimeAsync(240_000);
		expect(cronTick).toHaveBeenCalledTimes(5);
		expect(subsTick).toHaveBeenCalledTimes(1);
	});
});
