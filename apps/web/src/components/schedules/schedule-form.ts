// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RecurrenceInput } from "@prismalens/wire";

export type Preset =
	"daily" | "weekdays" | "weekly" | "interval" | "once" | "cron";

/** The form's When section; every preset compiles to one stored recurrence (#979). */
export interface WhenForm {
	preset: Preset;
	/** HH:MM in `timezone`. */
	time: string;
	timezone: string;
	/** 0 Sunday … 6 Saturday. */
	days: number[];
	everyMinutes: number;
	startAt: string;
	/** YYYY-MM-DD in `timezone`, for one time. */
	date: string;
	cron: string;
}

const hm = (time: string) => {
	const [h = "0", m = "0"] = time.split(":");
	return { h: Number(h), m: Number(m) };
};

/** The day of `at` in `timeZone`, as a date field holds it. */
const dayIn = (timeZone: string, at: Date) =>
	new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(at);

/** How far `timeZone` is ahead of UTC at `at`, in milliseconds. */
function zoneOffset(at: Date, timeZone: string): number {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		hourCycle: "h23",
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
	}).formatToParts(at);
	const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
	return (
		Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute")) -
		at.getTime()
	);
}

/** The wall clock's `date` and `time` in `timeZone`, as an instant; a time the clock skips lands after the gap. */
function instantAt(date: string, time: string, timeZone: string): Date {
	const { h, m } = hm(time);
	const wall = Date.parse(
		`${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`,
	);
	const near = new Date(wall - zoneOffset(new Date(wall), timeZone));
	const offset = zoneOffset(near, timeZone);
	const at = new Date(wall - offset);
	return zoneOffset(at, timeZone) === offset ? at : near;
}

export function recurrenceOf(f: WhenForm, now = new Date()): RecurrenceInput {
	if (f.preset === "once")
		return {
			type: "once",
			at: instantAt(f.date, f.time, f.timezone).toISOString(),
		};
	if (f.preset === "interval")
		return {
			type: "interval",
			everyMinutes: f.everyMinutes,
			anchorAt: instantAt(
				dayIn(f.timezone, now),
				f.startAt,
				f.timezone,
			).toISOString(),
		};
	if (f.preset === "cron")
		return { type: "cron", expr: f.cron.trim(), timezone: f.timezone };
	const { h, m } = hm(f.time);
	const dow =
		f.preset === "daily"
			? "*"
			: f.preset === "weekdays"
				? "1-5"
				: [...f.days].sort((a, b) => a - b).join(",") || "1";
	return { type: "cron", expr: `${m} ${h} * * ${dow}`, timezone: f.timezone };
}

export function defaultWhen(timezone: string, now = new Date()): WhenForm {
	return {
		preset: "weekdays",
		time: "09:00",
		timezone,
		days: [1, 2, 3, 4, 5],
		everyMinutes: 60,
		startAt: "00:00",
		date: dayIn(timezone, new Date(now.getTime() + 86_400_000)),
		cron: "0 9 * * 1-5",
	};
}

/** A stored recurrence back into the preset it came from; anything else opens as Cron. */
export function formOf(r: RecurrenceInput, hostZone = "UTC"): WhenForm {
	/** The wall clock in `hostZone`, as a time field holds it: HH:mm. */
	const clockOf = (at: string) => {
		const when = new Date(at);
		return new Date(when.getTime() + zoneOffset(when, hostZone))
			.toISOString()
			.slice(11, 16);
	};
	if (r.type === "once")
		return {
			...defaultWhen(hostZone),
			preset: "once",
			date: dayIn(hostZone, new Date(r.at)),
			time: clockOf(r.at),
		};
	if (r.type === "interval") {
		return {
			...defaultWhen(hostZone),
			preset: "interval",
			everyMinutes: r.everyMinutes,
			startAt: clockOf(r.anchorAt),
		};
	}
	const base = { ...defaultWhen(r.timezone), cron: r.expr };
	const [minute, hour, dom, month, dow = ""] = r.expr.trim().split(/\s+/);
	if (
		!/^\d+$/.test(minute ?? "") ||
		!/^\d+$/.test(hour ?? "") ||
		dom !== "*" ||
		month !== "*"
	)
		return { ...base, preset: "cron" };
	const time = `${hour?.padStart(2, "0")}:${minute?.padStart(2, "0")}`;
	if (dow === "*") return { ...base, preset: "daily", time };
	if (dow === "1-5") return { ...base, preset: "weekdays", time };
	if (/^[0-6](,[0-6])*$/.test(dow))
		return {
			...base,
			preset: "weekly",
			time,
			days: dow.split(",").map(Number),
		};
	return { ...base, preset: "cron" };
}

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_OF = [
	"Sundays",
	"Mondays",
	"Tuesdays",
	"Wednesdays",
	"Thursdays",
	"Fridays",
	"Saturdays",
];

const CRON_FIELDS: [string, number, number][] = [
	["minute", 0, 59],
	["hour", 0, 23],
	["day", 1, 31],
	["month", 1, 12],
	["weekday", 0, 7],
];

/** What is wrong with a cron expression made of numbers, in plain words; the server judges the rest. */
export function cronFault(expr: string): string | null {
	const parts = expr.trim().split(/\s+/).filter(Boolean);
	if (parts.length !== 5)
		return `This has ${parts.length} ${parts.length === 1 ? "part" : "parts"}. It needs 5: minute, hour, day, month, weekday.`;
	for (const [i, [what, low, high]] of CRON_FIELDS.entries())
		for (const n of (parts[i] ?? "").replace(/\/\d+/g, "").match(/\d+/g) ?? [])
			if (Number(n) < low || Number(n) > high)
				return `The ${what} is ${n}. It goes from ${low} to ${high}.`;
	return null;
}

/** "1 hour", "6 hours", "45 minutes": a span in words, never a fraction of an hour. */
export function spanText(minutes: number): string {
	if (minutes % 60 !== 0)
		return minutes === 1 ? "1 minute" : `${minutes} minutes`;
	return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
}

/** A recurrence as a row's words: "Every weekday at 09:00", "Every 30 minutes"; null for a custom cron. */
export function cadenceText(r: RecurrenceInput): string | null {
	if (r.type === "once") return "Once";
	if (r.type === "interval")
		return r.everyMinutes === 60
			? "Every hour"
			: `Every ${spanText(r.everyMinutes)}`;
	const f = formOf(r);
	switch (f.preset) {
		case "daily":
			return `Every day at ${f.time}`;
		case "weekdays":
			return `Every weekday at ${f.time}`;
		case "weekly": {
			const [day, ...more] = f.days;
			return more.length || day === undefined
				? `${f.days.map((d) => DAY[d]).join(", ")} at ${f.time}`
				: `${DAYS_OF[day]} at ${f.time}`;
		}
		default:
			return null;
	}
}
