#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Reads `pnpm audit --json` output and prints `clean`, `advisories` or `error` (dependency-audit.yml).
 * pnpm exits 1 both on high/critical advisories and when the audit endpoint fails, so the exit code
 * alone would file an outage as advisories.
 *
 *   node scripts/audit-verdict.mjs <audit.json>
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `{ state, high, critical }`: `error` unless the text is a report with high and critical counts. */
export function auditVerdict(text) {
	let report;
	try {
		report = JSON.parse(text);
	} catch {
		return { state: "error", high: 0, critical: 0 };
	}
	const v = report?.metadata?.vulnerabilities;
	if (
		report?.error ||
		!Number.isInteger(v?.high) ||
		!Number.isInteger(v?.critical)
	)
		return { state: "error", high: 0, critical: 0 };
	return {
		state: v.high + v.critical > 0 ? "advisories" : "clean",
		high: v.high,
		critical: v.critical,
	};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	let text = "";
	try {
		text = readFileSync(process.argv[2], "utf8");
	} catch {}
	console.log(auditVerdict(text).state);
}
