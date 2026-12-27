// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type RecurrenceInput, RecurrenceSchema } from "@prismalens/wire";
import { Cron } from "croner";
import * as clock from "../../host/clock.js";

/** A calendar schedule in a time zone, an elapsed interval that DST never touches (#979), or one time. */
export type Recurrence =
	| { type: "cron"; expr: string; timezone: string }
	| { type: "interval"; everyMinutes: number; anchorAt: Date }
	| { type: "once"; at: Date };

export type CronShape = "fixed" | "repeating";

export function toRecurrence(input: RecurrenceInput): Recurrence {
	if (input.type === "interval")
		return { ...input, anchorAt: new Date(input.anchorAt) };
	if (input.type === "once") return { type: "once", at: new Date(input.at) };
	return input;
}

/** A stored recurrence, or null when it can't be read: its schedule then sends nothing. */
export function readRecurrence(json: string): Recurrence | null {
	try {
		const r = toRecurrence(RecurrenceSchema.parse(JSON.parse(json)));
		// Croner refuses a broken expression or an unknown zone only when asked for a time.
		nextAfter(r, new Date(0));
		return r;
	} catch {
		return null;
	}
}

export const DUE_WALK_BOUND = 5000;

const cronOf = (expr: string, timezone?: string) =>
	new Cron(expr, { timezone, paused: true });

/** Fixed: one minute and one hour. A repeated autumn hour runs once only for this shape (croner's pattern docs). */
export function cronShape(expr: string): CronShape {
	const [minute = "", hour = ""] = expr.trim().split(/\s+/);
	return /^\d+$/.test(minute) && /^\d+$/.test(hour) ? "fixed" : "repeating";
}

/** Why the recurrence can't be saved, or null. */
export function recurrenceError(
	r: Recurrence,
	now: Date = clock.date(),
): string | null {
	if (r.type === "once")
		return r.at > now ? null : "That time has passed. Pick a later one.";
	if (r.type === "interval") {
		if (!Number.isInteger(r.everyMinutes) || r.everyMinutes < 1)
			return "An interval is a whole number of minutes, 1 or more.";
		const second = r.anchorAt.getTime() + r.everyMinutes * 60_000;
		return Number.isNaN(new Date(second).getTime())
			? "This schedule never runs."
			: null;
	}
	if (r.expr.trim().split(/\s+/).length !== 5)
		return "A cron expression has five fields: minute, hour, day of month, month, day of week.";
	try {
		return cronOf(r.expr, r.timezone).nextRun()
			? null
			: "This cron expression never runs.";
	} catch (error) {
		return `Not a cron expression PrismaLens can read: ${(error as Error).message}`;
	}
}

const crons = new WeakMap<Recurrence, Cron>();

/** The first slot strictly after `after`. */
function nextAfter(r: Recurrence, after: Date): Date | null {
	if (r.type === "once") return r.at > after ? r.at : null;
	if (r.type === "interval") {
		const step = r.everyMinutes * 60_000;
		const k = Math.floor((after.getTime() - r.anchorAt.getTime()) / step) + 1;
		return new Date(r.anchorAt.getTime() + Math.max(k, 0) * step);
	}
	let cron = crons.get(r);
	if (!cron) {
		cron = cronOf(r.expr, r.timezone);
		crons.set(r, cron);
	}
	return cron.nextRun(after);
}

/** The first slot at or after `at`; croner resolves to whole seconds, so a slot equal to `at` counts. */
export function firstSlotAtOrAfter(r: Recurrence, at: Date): Date | null {
	return nextAfter(r, new Date(at.getTime() - 1));
}

export function nextSlots(r: Recurrence, after: Date, n: number): Date[] {
	const out: Date[] = [];
	let cursor = after;
	while (out.length < n) {
		const next = nextAfter(r, cursor);
		if (!next) break;
		out.push(next);
		cursor = next;
	}
	return out;
}

export interface DueSlots {
	/** The latest slot at or before now, or null when none is due or the backlog overflowed. */
	candidate: Date | null;
	/** Due slots walked, the candidate included. */
	count: number;
	overflow: boolean;
	/** The first slot after now: the schedule's next cursor. Null: no time is left. */
	next: Date | null;
}

export interface DueOptions {
	bound?: number;
	/** Past the bound, only slots this recent can still run, so only they are walked (adversary OBJ-007). */
	windowMs?: number;
}

/** Walks forward from the stored cursor so no due slot is skipped (#979, adversary OBJ-007). */
export function dueSlots(
	r: Recurrence,
	cursor: Date,
	now: Date,
	{ bound = DUE_WALK_BOUND, windowMs = 0 }: DueOptions = {},
): DueSlots {
	let slot: Date | null = cursor;
	let candidate: Date | null = null;
	let count = 0;
	while (slot && slot.getTime() <= now.getTime()) {
		if (count === bound) return recentSlots(r, now, windowMs, count);
		candidate = slot;
		count++;
		slot = nextAfter(r, slot);
	}
	return { candidate, count, overflow: false, next: slot };
}

/** The latest slot inside [now - window, now], walked inclusively; older history is only counted. */
function recentSlots(
	r: Recurrence,
	now: Date,
	windowMs: number,
	counted: number,
): DueSlots {
	// A window reaching before 1970 is the whole past.
	const from = new Date(Math.max(now.getTime() - windowMs, 0));
	let slot = firstSlotAtOrAfter(r, from);
	let candidate: Date | null = null;
	while (slot && slot.getTime() <= now.getTime()) {
		candidate = slot;
		slot = nextAfter(r, slot);
	}
	return { candidate, count: counted, overflow: true, next: slot };
}
