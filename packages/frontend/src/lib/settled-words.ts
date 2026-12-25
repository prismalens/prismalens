// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SettledInfo } from "@prismalens/contracts";
import { formatDate, formatDayClock } from "@/lib/format-time";
import { holdWords } from "@/lib/settle-holds";

/** The thread whose agent settled it, as the line names it. */
export const settlerName = (s: SettledInfo) =>
	s.thread?.title ? `“${s.thread.title}”` : "another thread";

/** What follows "Settled": why, and when. */
export function settledWhy(s: SettledInfo, now: number): string {
	const at = formatDayClock(s.at, now);
	if (s.by === "person") return `by you at ${at}`;
	if (s.by === "thread") return `by ${settlerName(s)} at ${at}`;
	if (s.by === "merge")
		return `when ${s.pr ? `#${s.pr}` : "its pull request"} merged, ${at}`;
	if (s.by === "quiet")
		return `after ${s.days} quiet ${s.days === 1 ? "day" : "days"}, ${formatDate(s.at)}`;
	return `at ${at}`;
}

/** What the settle ends, or has ended; null when it held nothing. */
export function settledEnds(s: SettledInfo, now: number): string | null {
	const parts = (["watches", "crons", "wakes"] as const).flatMap((h) => {
		const n = s.ends?.[h] ?? 0;
		return n ? [holdWords(h, n)] : [];
	});
	const last = parts.pop();
	if (!last) return null;
	const pending = !!s.undoUntil && Date.parse(s.undoUntil) > now;
	return `${pending ? "Will end" : "Ended"} ${parts.length ? `${parts.join(", ")} and ${last}` : last}`;
}
