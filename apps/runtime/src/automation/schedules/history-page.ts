// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/server";
import type { OlderMessages } from "@prismalens/wire";

/** A message by the time it shows; `id` orders those that share one. */
export type Dated = { at: Date; id: string };

export type HistoryQuery = {
	limit: number;
	cursor?: string;
	tz?: string;
	day?: string;
};

const newestFirst = (a: Dated, b: Dated) =>
	b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

function readCursor(cursor: string): Dated {
	const [time = "", id] = cursor.split("|");
	const at = new Date(time);
	if (!id || Number.isNaN(at.getTime()))
		throw new ORPCError("BAD_REQUEST", { message: "Not a page cursor." });
	return { at, id };
}

/** The calendar day, "YYYY-MM-DD", an instant falls on in `timeZone`. */
function dayIn(timeZone: string): (at: Date) => string {
	const format = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	return (at) => {
		const parts = new Map(
			format.formatToParts(at).map((p) => [p.type, p.value]),
		);
		return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}`;
	};
}

/** One page, newest first. A day is filtered and counted by the same reading of `at`. */
export function historyPage<T extends Dated>(
	items: readonly T[],
	{ limit, cursor, tz, day }: HistoryQuery,
): { page: T[]; nextCursor: string | null; older: OlderMessages | null } {
	const dayOf = tz ? dayIn(tz) : null;
	const after = cursor ? readCursor(cursor) : null;
	const rows = items
		.filter((r) => !day || dayOf?.(r.at) === day)
		.filter((r) => !after || newestFirst(after, r) < 0)
		.sort(newestFirst);
	const page = rows.slice(0, limit);
	const rest = rows.slice(limit);
	const last = page.at(-1);
	let older: OlderMessages | null = null;
	if (dayOf && !day && !after) {
		const counts = new Map<string, number>();
		for (const r of rest) {
			const d = dayOf(r.at);
			counts.set(d, (counts.get(d) ?? 0) + 1);
		}
		older = {
			total: rest.length,
			days: [...counts].map(([d, count]) => ({ day: d, count })),
		};
	}
	return {
		page,
		nextCursor:
			rest.length && last ? `${last.at.toISOString()}|${last.id}` : null,
		older,
	};
}
