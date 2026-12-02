// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How far a PR may run over a first-paint budget with a warning; a release PR gets none. */
export const PR_TOLERANCE = 0.05;

/**
 * One measure against its budget: `ok` within it, `warn` over it by at most `tolerance`
 * (a share of the budget), `over` past that.
 * @param {number} measured
 * @param {number} budget
 * @param {number} tolerance
 * @returns {"ok" | "warn" | "over"}
 */
export function verdict(measured, budget, tolerance) {
	if (measured <= budget) return "ok";
	return measured <= budget * (1 + tolerance) ? "warn" : "over";
}
