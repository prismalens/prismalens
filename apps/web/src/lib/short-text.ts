// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { relTime } from "@/components/kit/rel-time";
/** The first clause of the agent's latest sentence, for a one-line headline. */
export function firstClause(text: string): string {
	const line = text.trim().split("\n")[0] ?? "";
	const cut = line.search(/[.;:](\s|$)/);
	return cut > 0 ? line.slice(0, cut) : line;
}
export function shortAge(at: string | Date, now: number | null): string {
	return relTime(at, now, { past: true });
}
