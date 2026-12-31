// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { differenceInCalendarDays } from "date-fns/differenceInCalendarDays";

const dateTime = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
});
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** One absolute timestamp format for the whole app: `3 Aug 2026, 11:00`. */
export function formatDateTime(value: string | number | Date): string {
	return dateTime.format(new Date(value));
}

const utc = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeStyle: "short",
	timeZone: "UTC",
});

/** The exact local time, then UTC when the viewer's zone is not UTC: a hover's words (#1101 time.zone). */
export function formatDateTimeUtc(value: string | number | Date): string {
	const when = new Date(value);
	const local = dateTime.format(when);
	return when.getTimezoneOffset() === 0
		? `${local} UTC`
		: `${local} · ${utc.format(when)} UTC`;
}

export function formatDate(value: string | number | Date): string {
	return dateOnly.format(new Date(value));
}

/** A run's elapsed time: `38s`, `4m 12s`, `1h 02m`. */
export function formatElapsed(totalSeconds: number): string {
	const s = Math.max(0, Math.floor(totalSeconds));
	if (s < 60) return `${s}s`;
	if (s < 3600)
		return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

const clockFmt = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hour12: false,
});
export const formatClockSeconds = (at: string) => clockFmt.format(new Date(at));

const clock = new Intl.DateTimeFormat(undefined, {
	hour: "2-digit",
	minute: "2-digit",
	hour12: false,
});

/** A time of day for in-run lines: `14:32`. */
export function formatClock(value: string | number | Date): string {
	return clock.format(new Date(value));
}

/** The time of day in `timeZone` as a time field holds it: `09:05`, whatever the viewer's locale. */
export function clockIn(timeZone: string, value: string | Date): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(new Date(value));
}

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const WEEK = 6 * 86_400_000;

/** A time with its day when it is not today: `14:32`, `Mon 18:41`, and past a week `3 Aug 2026 18:41` (#981). */
export function formatDayClock(
	value: string | number | Date,
	now: number,
): string {
	const when = new Date(value);
	const start = new Date(now);
	start.setHours(0, 0, 0, 0);
	const clockText = formatClock(when);
	if (when.getTime() >= start.getTime()) return clockText;
	if (start.getTime() - when.getTime() <= WEEK)
		return `${weekday.format(when)} ${clockText}`;
	return `${formatDate(when)} ${clockText}`;
}

/** `formatDayClock` for a time to come: `14:32` today, `Mon 18:41` within a week, else with the date. */
export function formatComingClock(
	value: string | number | Date,
	now: number,
): string {
	const when = new Date(value);
	const days = differenceInCalendarDays(when, now);
	const clockText = formatClock(when);
	if (days < 1) return clockText;
	if (days < 7) return `${weekday.format(when)} ${clockText}`;
	return `${formatDate(when)} ${clockText}`;
}

/** A schedule's timetable with its zone, "Every day at 02:00 UTC", so a reader abroad can place it. */
export function scheduleWhen(s: {
	description: string;
	recurrence: { type: string; timezone?: string };
}): string {
	const tz = s.recurrence.type === "cron" ? s.recurrence.timezone : undefined;
	if (!tz) return s.description;
	try {
		const zone = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			timeZoneName: "short",
		})
			.formatToParts(new Date())
			.find((p) => p.type === "timeZoneName")?.value;
		return zone ? `${s.description} ${zone}` : s.description;
	} catch {
		return s.description;
	}
}
