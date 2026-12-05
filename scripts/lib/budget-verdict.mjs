// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync } from "node:fs";

/**
 * One measure against its two numbers: `over` past the ceiling, which blocks PRs and
 * releases alike; `warn` above the baseline, which never blocks (#1353); `ok` otherwise.
 * @param {number} measured
 * @param {number} ceiling
 * @param {number} [baseline]
 * @returns {"ok" | "warn" | "over"}
 */
export function verdict(measured, ceiling, baseline = ceiling) {
	// Negated so a missing or non-numeric ceiling reads as over, never as unlimited.
	if (!(measured <= ceiling)) return "over";
	return measured > baseline ? "warn" : "ok";
}

/**
 * The change against the baseline, as every budget line prints it: `+1.4 KB vs baseline`.
 * @param {number} measured
 * @param {number} baseline
 * @param {"bytes" | "files" | "share"} unit
 */
export function delta(measured, baseline, unit) {
	const d = measured - baseline;
	const n = Math.abs(d);
	const size =
		unit === "files"
			? `${n} files`
			: unit === "share"
				? `${Number(n.toFixed(4))}`
				: n < 1000
					? `${n} B`
					: n < 1e6
						? `${(n / 1000).toFixed(1)} KB`
						: `${(n / 1e6).toFixed(1)} MB`;
	return `${d < 0 ? "-" : "+"}${size} vs baseline`;
}

/** Appends lines to the CI job's summary; does nothing outside GitHub Actions. */
export function summarize(lines) {
	const file = process.env.GITHUB_STEP_SUMMARY;
	if (file && lines.length)
		appendFileSync(file, `${lines.map((l) => `- ${l}`).join("\n")}\n`);
}
