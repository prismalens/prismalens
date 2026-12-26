// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The words for what a Stop paused on a thread, until Resume (#1334 L13). */
import type { ScheduledItem } from "@prismalens/contracts";
import { SETTLE_HOLDS } from "@/lib/settle-holds";

const WORDS: Readonly<
	Record<ScheduledItem["type"], { one: string; many: string }>
> = {
	cron: { one: "schedule", many: "schedules" },
	pr: SETTLE_HOLDS.watches,
	wake: SETTLE_HOLDS.wakes,
};

/** One thing's own row while its thread is stopped. */
export const STOPPED_ROW = {
	word: "Paused: thread stopped",
	hint: "Resume brings this back",
} as const;

/** Whether a Stop paused it; one the person switched off stays off on Resume. */
export const isStopped = (item: ScheduledItem): boolean =>
	item.type === "cron" ? item.job.paused === "stopped" : item.paused;

/** "1 schedule and 2 pull request watches paused"; null when a Stop paused nothing. */
export function stoppedLine(items: readonly ScheduledItem[]): string | null {
	const parts = (Object.keys(WORDS) as ScheduledItem["type"][]).flatMap((t) => {
		const n = items.filter((i) => i.type === t && isStopped(i)).length;
		return n ? [`${n} ${n === 1 ? WORDS[t].one : WORDS[t].many}`] : [];
	});
	if (!parts.length) return null;
	return `${new Intl.ListFormat("en").format(parts)} paused`;
}
