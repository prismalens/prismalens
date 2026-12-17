// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PreRunDetail, PreRunSource } from "@prismalens/contracts";

/** A run detail's pre-run context that holds a snapshot: ready or not saved. */
export type PreRunRead = Exclude<PreRunDetail, { state: "unavailable" }>;

/** The snapshot of a run's pre-run context; null when there is none to show. */
export const preRunRead = (p: PreRunDetail | null | undefined) =>
	p && p.state !== "unavailable" ? p : null;

/** The run strip's snapshot step, in a few words. */
export function snapshotLine(p: PreRunDetail | null | undefined): string {
	const read = preRunRead(p);
	if (!read) return "No snapshot";
	const line = coverageLine(coverageCounts(read.sources));
	return read.state === "not-saved" ? `${line}, not saved` : line;
}

export interface CoverageCounts {
	found: number;
	empty: number;
	skipped: number;
	notRead: number;
	/** found + empty: both answered for the window (C6, OBJ-015). */
	read: number;
}

export function coverageCounts(
	sources: Pick<PreRunSource, "status">[],
): CoverageCounts {
	const n = (s: PreRunSource["status"]) =>
		sources.filter((x) => x.status === s).length;
	const found = n("found");
	const empty = n("empty");
	return {
		found,
		empty,
		skipped: n("skipped"),
		notRead: n("not-read"),
		read: found + empty,
	};
}

/** "2 read, 1 skipped", "5 read, 1 skipped, 2 not read", "0 read". */
export function coverageLine(c: CoverageCounts): string {
	return [
		`${c.read} read`,
		...(c.skipped ? [`${c.skipped} skipped`] : []),
		...(c.notRead ? [`${c.notRead} not read`] : []),
	].join(", ");
}
