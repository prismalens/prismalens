// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContext } from "@prismalens/wire";
import { formatDateTime } from "@/lib/format-time";

export type Recurrence = Extract<
	ThreadContext,
	{ kind: "schedule" }
>["schedule"]["recurrence"];

/** How a schedule repeats, in words: "Every day", "Every 2 hours"; a cron one through `cron`. */
export function recurrenceLine(
	r: Recurrence,
	cron: (expr: string, timezone: string) => string = (expr, tz) =>
		`${expr} (${tz})`,
): string {
	if (!r) return "Runs only when started";
	if (r.type === "cron") return cron(r.expr, r.timezone);
	if (r.type === "once") return `Once, ${formatDateTime(new Date(r.at))}`;
	const m = r.everyMinutes;
	if (m % 1440 === 0)
		return m === 1440 ? "Every day" : `Every ${m / 1440} days`;
	if (m % 60 === 0) return m === 60 ? "Every hour" : `Every ${m / 60} hours`;
	return `Every ${m} minutes`;
}
