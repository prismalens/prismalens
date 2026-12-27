// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	cadenceText,
	cronFault,
	defaultWhen,
	formOf,
	recurrenceOf,
	spanText,
	type WhenForm,
} from "./schedule-form";

const base: WhenForm = {
	preset: "weekdays",
	time: "09:00",
	timezone: "Asia/Kolkata",
	days: [1, 2, 3, 4, 5],
	everyMinutes: 360,
	startAt: "00:00",
	date: "2026-10-30",
	cron: "",
};

describe("recurrenceOf (#979)", () => {
	it("compiles each preset to the recurrence the API stores", () => {
		expect(recurrenceOf({ ...base, preset: "daily" })).toEqual({
			type: "cron",
			expr: "0 9 * * *",
			timezone: "Asia/Kolkata",
		});
		expect(recurrenceOf(base)).toMatchObject({ expr: "0 9 * * 1-5" });
		expect(recurrenceOf({ ...base, preset: "weekly", days: [1, 3], time: "07:30" })).toMatchObject({
			expr: "30 7 * * 1,3",
		});
		expect(recurrenceOf({ ...base, preset: "cron", cron: " 0 9,17 * * 1-5 " })).toMatchObject({
			expr: "0 9,17 * * 1-5",
		});
	});

	it("anchors an interval on today's start time, as an elapsed interval", () => {
		const r = recurrenceOf({ ...base, timezone: "UTC", preset: "interval", everyMinutes: 360, startAt: "00:00" }, new Date("2026-10-30T12:40:00Z"));
		expect(r).toEqual({ type: "interval", everyMinutes: 360, anchorAt: "2026-10-30T00:00:00.000Z" });
	});

	it("reads a stored recurrence back into the form it came from", () => {
		expect(formOf({ type: "cron", expr: "0 9 * * 1-5", timezone: "UTC" })).toMatchObject({
			preset: "weekdays",
			time: "09:00",
			timezone: "UTC",
		});
		expect(formOf({ type: "cron", expr: "30 7 * * 1,3", timezone: "UTC" })).toMatchObject({
			preset: "weekly",
			days: [1, 3],
		});
		expect(formOf({ type: "cron", expr: "*/30 9-17 * * *", timezone: "UTC" })).toMatchObject({
			preset: "cron",
			cron: "*/30 9-17 * * *",
		});
		expect(
			formOf({ type: "interval", everyMinutes: 360, anchorAt: "2026-10-30T00:00:00.000Z" }),
		).toMatchObject({ preset: "interval", everyMinutes: 360 });
	});

	it("shows an interval's start in the host zone it was entered in, and round-trips", () => {
		const stored = { type: "interval" as const, everyMinutes: 360, anchorAt: "2026-10-30T03:30:00.000Z" };
		const f = formOf(stored, "Asia/Kolkata");
		expect(f).toMatchObject({ preset: "interval", startAt: "09:00", timezone: "Asia/Kolkata" });
		expect(recurrenceOf(f, new Date("2026-10-30T12:40:00Z"))).toEqual(stored);
	});
});

describe("cadenceText (#1101 bar 22.1)", () => {
	const cron = (expr: string) => ({ type: "cron" as const, expr, timezone: "UTC" });
	it.each([
		["0 9 * * 1-5", "Every weekday at 09:00"],
		["30 7 * * *", "Every day at 07:30"],
		["0 18 * * 1,3", "Mon, Wed at 18:00"],
		["0 17 * * 5", "Fridays at 17:00"],
		["*/5 * * * *", null],
	])("%s reads %s", (expr, text) => {
		expect(cadenceText(cron(expr))).toBe(text);
	});
	it("reads an interval in hours", () => {
		expect(
			cadenceText({
				type: "interval",
				everyMinutes: 360,
				anchorAt: "2026-11-05T00:00:00.000Z",
			}),
		).toBe("Every 6 hours");
	});
});


describe("an interval that is not a whole hour", () => {
	const stored = { type: "interval" as const, everyMinutes: 15, anchorAt: "2026-10-30T00:00:00.000Z" };
	it("opens in the dialog as 15 minutes and saves 15 minutes, not an hour", () => {
		const f = formOf(stored, "UTC");
		expect(f.everyMinutes).toBe(15);
		expect(recurrenceOf(f, new Date("2026-10-30T12:40:00Z"))).toEqual(stored);
	});
	it.each([
		[45, "45 minutes"],
		[60, "1 hour"],
		[90, "90 minutes"],
		[360, "6 hours"],
	])("a span of %i minutes reads %s", (m, text) => {
		expect(spanText(m)).toBe(text);
	});
});

describe("once", () => {
	const once = (at: string) => ({ type: "once" as const, at });

	it.each([
		["Asia/Kolkata", "2026-12-31T20:00:00.000Z", "2027-01-01", "01:30"],
		["America/New_York", "2026-03-08T06:59:00.000Z", "2026-03-08", "01:59"],
		["America/New_York", "2026-03-08T07:00:00.000Z", "2026-03-08", "03:00"],
		["America/New_York", "2026-11-01T04:30:00.000Z", "2026-11-01", "00:30"],
		["America/New_York", "2026-11-01T07:00:00.000Z", "2026-11-01", "02:00"],
		["Europe/London", "2026-03-29T01:00:00.000Z", "2026-03-29", "02:00"],
	])("in %s, %s reads %s %s and goes back the same", (zone, at, date, time) => {
		const f = formOf(once(at), zone);
		expect(f).toMatchObject({ preset: "once", timezone: zone, date, time });
		expect(recurrenceOf(f)).toEqual(once(at));
	});

	it("starts on tomorrow's date in the form's zone", () => {
		expect(
			defaultWhen("Asia/Kolkata", new Date("2026-10-30T20:00:00Z")).date,
		).toBe("2026-11-01");
	});

	it("reads Once on a card", () => {
		expect(cadenceText(once("2026-10-30T00:00:00.000Z"))).toBe("Once");
	});
});

describe("cronFault", () => {
	it.each([
		["", "This has 0 parts. It needs 5: minute, hour, day, month, weekday."],
		["5", "This has 1 part. It needs 5: minute, hour, day, month, weekday."],
		["0 9 * *", "This has 4 parts. It needs 5: minute, hour, day, month, weekday."],
		["0 0 9 * * *", "This has 6 parts. It needs 5: minute, hour, day, month, weekday."],
		["60 9 * * *", "The minute is 60. It goes from 0 to 59."],
		["0 24 * * *", "The hour is 24. It goes from 0 to 23."],
		["0 9 0 * *", "The day is 0. It goes from 1 to 31."],
		["0 9 * 13 *", "The month is 13. It goes from 1 to 12."],
		["0 9 * * 1,8", "The weekday is 8. It goes from 0 to 7."],
		["0 9-25 * * *", "The hour is 25. It goes from 0 to 23."],
	])("'%s' says what is wrong", (expr, text) => {
		expect(cronFault(expr)).toBe(text);
	});

	it.each(["0 9 * * 1-5", "*/90 0-23/2 1,31 12 7", " 59 23 * * 0 "])(
		"'%s' is left to the server",
		(expr) => {
			expect(cronFault(expr)).toBeNull();
		},
	);
});
