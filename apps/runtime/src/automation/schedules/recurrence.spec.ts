// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	cronShape,
	dueSlots,
	firstSlotAtOrAfter,
	nextSlots,
	type Recurrence,
	readRecurrence,
	recurrenceError,
} from "./recurrence.js";

const ny = (expr: string): Recurrence => ({
	type: "cron",
	expr,
	timezone: "America/New_York",
});
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe("cron shapes (#979, adversary OBJ-008)", () => {
	it("calls single minute and hour fixed, and lists, ranges or steps repeating", () => {
		expect(cronShape("30 9 * * 1-5")).toBe("fixed");
		expect(cronShape("0 9,17 * * *")).toBe("repeating");
		expect(cronShape("*/30 1 * * *")).toBe("repeating");
		expect(cronShape("0 8-18 * * *")).toBe("repeating");
	});

	it("refuses an expression croner cannot parse, and takes a daily one", () => {
		expect(recurrenceError(ny("61 9 * * *"))).toMatch(/cron/i);
		expect(recurrenceError(ny("0 9 * * *"))).toBeNull();
	});

	it("takes runs 5 minutes apart and refuses 4, as an expression or an interval", () => {
		const every = (everyMinutes: number): Recurrence => ({
			type: "interval",
			everyMinutes,
			anchorAt: new Date(0),
		});
		const refused = "Times must be at least 5 minutes apart.";
		expect([
			recurrenceError(ny("*/4 * * * *")),
			recurrenceError(every(4)),
			recurrenceError(ny("*/5 * * * *")),
			recurrenceError(every(5)),
		]).toEqual([refused, refused, null, null]);
	});
});

describe("calendar validation", () => {
	const error = (expr: string) =>
		recurrenceError({ type: "cron", expr, timezone: "UTC" });

	it("gives each refusal its own message", () => {
		expect(error("0 9 * *")).toBe(
			"A cron expression has five fields: minute, hour, day of month, month, day of week.",
		);
		expect(error("61 9 * * *")).toBe(
			"Not a cron expression PrismaLens can read: CronPattern: Invalid value for minute: 61",
		);
		expect(error("0 9 30 2 *")).toBe("This cron expression never runs.");
		expect(error("*/14 * * * *")).toBe("Times must be at least 5 minutes apart.");
		expect(error("*/15 * * * *")).toBeNull();
	});

	it("checks the gaps between the next 200 runs from the clock's time", () => {
		// One minute apart only where 31 Dec meets 1 Jan.
		const closeAtNewYear = "0,59 0,23 1-31/2 1,3,5,7,10,12 *";
		vi.setSystemTime(new Date("2026-05-29T00:30:00Z")); // the pair is runs 199 and 200
		expect(error(closeAtNewYear)).toBe("Times must be at least 5 minutes apart.");
		vi.setSystemTime(new Date("2026-05-28T12:00:00Z")); // one run earlier: 200 and 201
		expect(error(closeAtNewYear)).toBeNull();
	});
});

describe("an invalid time zone (#983)", () => {
	it("is a recurrenceError result, not a throw", () => {
		const bad: Recurrence = {
			type: "cron",
			expr: "0 9 * * *",
			timezone: "Not/AZone",
		};
		expect(() => recurrenceError(bad)).not.toThrow();
		expect(recurrenceError(bad)).toMatch(/cron/i);
	});
});

describe("daylight saving (#979)", () => {
	it("moves a fixed time inside the spring gap to the first valid time that day", () => {
		const [first, second] = nextSlots(
			ny("30 2 * * *"),
			new Date("2026-03-07T12:00:00Z"),
			2,
		);
		expect(iso(first)).toBe("2026-03-08T07:00:00.000Z"); // 03:00 EDT
		expect(iso(second)).toBe("2026-03-09T06:30:00.000Z"); // 02:30 EDT
	});

	it("runs a fixed time in the repeated autumn hour once", () => {
		const slots = nextSlots(
			ny("30 1 * * *"),
			new Date("2026-10-31T12:00:00Z"),
			2,
		);
		expect(slots.map(iso)).toEqual([
			"2026-11-01T05:30:00.000Z", // 01:30 EDT, the first pass
			"2026-11-02T06:30:00.000Z",
		]);
	});

	it("runs a repeating expression in both passes of the repeated hour, as documented", () => {
		const slots = nextSlots(
			ny("30 1,3 * * *"),
			new Date("2026-10-31T12:00:00Z"),
			3,
		);
		expect(slots.map(iso)).toEqual([
			"2026-11-01T05:30:00.000Z",
			"2026-11-01T06:30:00.000Z",
			"2026-11-01T08:30:00.000Z",
		]);
	});

	it("keeps an elapsed interval exact across the change", () => {
		const every6h: Recurrence = {
			type: "interval",
			everyMinutes: 360,
			anchorAt: new Date("2026-11-01T00:00:00Z"),
		};
		const slots = nextSlots(every6h, new Date("2026-11-01T00:00:00Z"), 3);
		expect(slots.map(iso)).toEqual([
			"2026-11-01T06:00:00.000Z",
			"2026-11-01T12:00:00.000Z",
			"2026-11-01T18:00:00.000Z",
		]);
	});
});

describe("the latest due slot (#979, adversary OBJ-007)", () => {
	const daily9 = ny("0 9 * * *");
	const slot = new Date("2026-06-01T13:00:00Z"); // 09:00 EDT

	it("finds a slot that is exactly now, and at every offset inside its first second", () => {
		expect(iso(firstSlotAtOrAfter(daily9, slot))).toBe(iso(slot));
		for (const ms of [0, 1, 250, 999]) {
			const now = new Date(slot.getTime() + ms);
			const due = dueSlots(daily9, slot, now);
			expect(iso(due.candidate)).toBe(iso(slot));
			expect(due.count).toBe(1);
			expect(iso(due.next)).toBe("2026-06-02T13:00:00.000Z");
		}
	});

	it("returns nothing due one millisecond before the slot", () => {
		const due = dueSlots(daily9, slot, new Date(slot.getTime() - 1));
		expect(due.candidate).toBeNull();
		expect(due.count).toBe(0);
		expect(iso(due.next)).toBe(iso(slot));
	});

	it("takes the latest of a backlog and counts the rest", () => {
		const now = new Date("2026-06-03T15:00:00Z");
		const due = dueSlots(daily9, slot, now);
		expect(iso(due.candidate)).toBe("2026-06-03T13:00:00.000Z");
		expect(due.count).toBe(3);
		expect(due.overflow).toBe(false);
	});

	it("walks a backlog of 101 slots to the true latest one", () => {
		const hourly: Recurrence = { type: "cron", expr: "0 * * * *", timezone: "UTC" };
		const from = new Date("2026-06-01T00:00:00Z");
		const now = new Date(from.getTime() + 100 * 3_600_000 + 5);
		const due = dueSlots(hourly, from, now);
		expect(due.count).toBe(101);
		expect(iso(due.candidate)).toBe(new Date(from.getTime() + 100 * 3_600_000).toISOString());
	});

	it("finds the latest slot past the walk's bound, at the boundary and just after (adversary OBJ-007)", () => {
		const q: Recurrence = { type: "cron", expr: "*/15 * * * *", timezone: "UTC" };
		const from = new Date("2026-01-01T00:00:00Z");
		const window = 6 * 60 * 60_000;
		for (const backlog of [4999, 5000, 5001, 6000]) {
			const last = new Date(from.getTime() + (backlog - 1) * 15 * 60_000);
			for (const offset of [0, 500, 7 * 60_000]) {
				const now = new Date(last.getTime() + offset);
				const due = dueSlots(q, from, now, { bound: 5000, windowMs: window });
				expect(iso(due.candidate)).toBe(iso(last));
				expect(due.overflow).toBe(backlog > 5000);
				expect(iso(due.next)).toBe(new Date(last.getTime() + 15 * 60_000).toISOString());
			}
		}
	}, 30_000);

	it("reports nothing to run when the whole backlog is older than the window", () => {
		const daily = ny("0 9 * * *");
		const now = new Date("2026-06-03T20:00:00Z"); // 11 h after the last slot
		const due = dueSlots(daily, slot, now, { bound: 1, windowMs: 6 * 60 * 60_000 });
		expect(due.overflow).toBe(true);
		expect(due.candidate).toBeNull();
		expect(iso(due.next)).toBe("2026-06-04T13:00:00.000Z");
	});

	it("skips the weekend for a weekday schedule", () => {
		const weekdays = ny("0 9 * * 1-5");
		const fri = new Date("2026-10-30T13:00:00Z");
		const due = dueSlots(weekdays, fri, new Date("2026-11-01T20:00:00Z"));
		expect(due.count).toBe(1);
		expect(iso(due.next)).toBe("2026-11-02T14:00:00.000Z"); // Mon 09:00 EST
	});
});

describe("one time", () => {
	const at = new Date("2026-06-01T13:00:00Z");
	const once: Recurrence = { type: "once", at };
	const passed = "That time has passed. Pick a later one.";

	it("has one slot, then none", () => {
		expect(nextSlots(once, new Date(at.getTime() - 1), 3).map(iso)).toEqual([iso(at)]);
		expect(nextSlots(once, at, 1)).toEqual([]);
		expect(dueSlots(once, at, new Date("2026-06-03T00:00:00Z"))).toEqual({
			candidate: at,
			count: 1,
			overflow: false,
			next: null,
		});
	});

	it("is refused at or before now, and taken one millisecond ahead", () => {
		expect([
			recurrenceError(once, new Date(at.getTime() - 1)),
			recurrenceError(once, at),
			recurrenceError(once, new Date(at.getTime() + 1)),
		]).toEqual([null, passed, passed]);
	});
});

describe("a stored recurrence", () => {
	it.each<[string, object, object]>([
		[
			"a zoned cron",
			{ type: "cron", expr: "30 9 * * *", timezone: "Asia/Kathmandu" },
			{ type: "cron", expr: "30 9 * * *", timezone: "Asia/Kathmandu" },
		],
		[
			"an interval",
			{ type: "interval", everyMinutes: 7, anchorAt: "2026-06-01T00:00:00.000Z" },
			{ type: "interval", everyMinutes: 7, anchorAt: new Date("2026-06-01T00:00:00Z") },
		],
		[
			"one time that has passed",
			{ type: "once", at: "2020-01-01T00:00:00.000Z" },
			{ type: "once", at: new Date("2020-01-01T00:00:00Z") },
		],
	])("reads %s", (_what, stored, read) => {
		expect(readRecurrence(JSON.stringify(stored))).toEqual(read);
	});

	it.each([
		["broken JSON", '{"type":"cron",'],
		["an unknown type", '{"type":"yearly","at":"2026-06-01T00:00:00.000Z"}'],
		["a bad expression", '{"type":"cron","expr":"61 9 * * *","timezone":"UTC"}'],
		["an unknown time zone", '{"type":"cron","expr":"0 9 * * *","timezone":"Not/AZone"}'],
		["one time with no time", '{"type":"once"}'],
	])("reads as null for %s", (_what, stored) => {
		expect(readRecurrence(stored)).toBeNull();
	});

	it("gives a zoned cron's times in that zone, whatever the host's", () => {
		const r = readRecurrence('{"type":"cron","expr":"30 9 * * *","timezone":"Asia/Kathmandu"}');
		expect(nextSlots(r as Recurrence, new Date("2026-06-01T00:00:00Z"), 2).map(iso)).toEqual([
			"2026-06-01T03:45:00.000Z",
			"2026-06-02T03:45:00.000Z",
		]);
	});
});
