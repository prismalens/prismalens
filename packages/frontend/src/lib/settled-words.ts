// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SettledInfo } from "@prismalens/contracts";
import { formatClock, formatDate, formatDayClock } from "@/lib/format-time";
import { holdWords } from "@/lib/settle-holds";

/** The thread whose agent settled it, as the line names it. */
export const settlerName = (s: SettledInfo) =>
	s.thread?.title ? `“${s.thread.title}”` : "another thread";

/** "at 16:11", "yesterday 11:06", "Thu 11:06": the day named as the transcript's time lines name it. */
function when(at: string, now: number): string {
	const day = new Date(at).toDateString();
	if (day === new Date(now).toDateString()) return `at ${formatClock(at)}`;
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	return day === yesterday.toDateString()
		? `yesterday ${formatClock(at)}`
		: formatDayClock(at, now);
}

/** What follows "Settled": why, and when. */
export function settledWhy(s: SettledInfo, now: number): string {
	const at = when(s.at, now);
	if (s.by === "person") return `by you ${at}`;
	if (s.by === "thread") return `by ${settlerName(s)} ${at}`;
	if (s.by === "merge")
		return `when ${s.pr ? `#${s.pr}` : "its pull request"} merged ${at}`;
	if (s.by === "quiet")
		return `after ${s.days} quiet ${s.days === 1 ? "day" : "days"}, ${formatDate(s.at)}`;
	return at;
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
