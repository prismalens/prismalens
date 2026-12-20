// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const DAY_MS = 24 * 60 * 60 * 1000;
export interface CorrelationWindow {
	start: Date;
	end: Date;
}

/**
 * The correlation window: [earliest alert start - 24h, report time]. With no
 * alert times, anchors the 24h look-back on the report time itself.
 */
export function computeWindow(
	alertStartTimes: Date[],
	reportTime: Date,
): CorrelationWindow {
	const times = alertStartTimes
		.map((d) => d.getTime())
		.filter((t) => Number.isFinite(t));
	const earliest = times.length > 0 ? Math.min(...times) : reportTime.getTime();
	return { start: new Date(earliest - DAY_MS), end: reportTime };
}
