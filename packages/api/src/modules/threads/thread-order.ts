// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The order a person gives a list of threads by hand: those without a place first, by activity,
 * then those with one, lowest first. Pure, so the rules have tests.
 */

import type { Sectioned, Unit } from "./thread-sections.js";

export interface Listed {
	id: string;
	place: number | null;
	lastActivityAt: Date;
}

const byId = (a: { id: string }, b: { id: string }) =>
	a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function byListOrder(a: Listed, b: Listed): number {
	if (a.place === null || b.place === null) {
		if (a.place !== null) return 1;
		if (b.place !== null) return -1;
		return (
			b.lastActivityAt.getTime() - a.lastActivityAt.getTime() || byId(a, b)
		);
	}
	return a.place - b.place || byId(a, b);
}

/** Where a drop lands: beside one shown row. */
export interface Beside {
	beforeId?: string;
	afterId?: string;
}

export interface Gap {
	/** The shown rows the drop lands between, the moved ones left out; nearest last and first. */
	above: string[];
	below: string[];
	/** The moved rows are already there, in this order. */
	same: boolean;
}

/** The gap decides, whichever side of it was named; null when the named row is not shown. */
export function gapOf(
	shown: readonly string[],
	moved: readonly string[],
	at: Beside,
): Gap | null {
	const named = shown.indexOf(at.beforeId ?? at.afterId ?? "");
	if (named < 0) return null;
	const cut = at.beforeId ? named : named + 1;
	const moving = new Set(moved);
	const stays = (id: string) => !moving.has(id);
	const above = shown.slice(0, cut).filter(stays);
	const below = shown.slice(cut).filter(stays);
	const after = [...above, ...moved, ...below];
	return {
		above,
		below,
		same:
			after.length === shown.length && after.every((id, i) => id === shown[i]),
	};
}

/**
 * `n` places strictly between two held ones, evenly apart; a missing side is open. Null when the
 * numbers have run out there, so the list needs a renumber.
 */
export function placesBetween(
	low: number | null,
	high: number | null,
	n: number,
): number[] | null {
	const at = (i: number): number => {
		if (low !== null && high !== null)
			return n === 1
				? (low + high) / 2
				: low + ((high - low) * (i + 1)) / (n + 1);
		if (low !== null) return low + i + 1;
		if (high !== null) return high - n + i;
		return i;
	};
	const places = Array.from({ length: n }, (_, i) => at(i));
	const run = [
		...(low === null ? [] : [low]),
		...places,
		...(high === null ? [] : [high]),
	];
	return run.every((p, i) => i === 0 || p > (run[i - 1] as number))
		? places
		: null;
}

/** One group's threads in the list's own order, settled ones after the shown. */
export function listedUnits<
	T extends Sectioned & { row: { listPosition: number | null } },
>(rows: T[]): Unit<T>[] {
	const last = (u: Unit<T>) => (u.section === "settled" ? 1 : 0);
	const placed = rows
		.map((row) => ({ ...row, place: row.row.listPosition, of: row }))
		.sort(byListOrder);
	return placed
		.map(({ of }) => ({
			section: of.section,
			threads: [of],
			lastActivityAt: of.lastActivityAt,
		}))
		.sort((a, b) => last(a) - last(b));
}
