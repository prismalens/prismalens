#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `node scripts/e2e-selected.mjs <dir>`: fails a focused e2e dispatch whose filters picked no test.
// Judged over every leg's json report, since one leg or project may rightly pick none.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Tests in Playwright json reports, leaving out the setup project the others depend on. */
export function selected(/** @type {any[]} */ reports) {
	const count = (/** @type {any} */ suite) =>
		[...(suite.specs ?? [])]
			.flatMap((spec) => spec.tests)
			.filter((t) => t.projectName !== "pair").length +
		(suite.suites ?? []).reduce(
			(/** @type {number} */ n, /** @type {any} */ s) => n + count(s),
			0,
		);
	return reports.reduce((n, report) => n + count(report), 0);
}

function main() {
	const dir = process.argv[2];
	const files = existsSync(dir)
		? readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) =>
				f.endsWith(".json"),
			)
		: [];
	const n = selected(
		files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8"))),
	);
	console.log(`${n} tests selected in ${files.length} reports`);
	if (n === 0) {
		console.error("::error::the specs and grep inputs selected no test");
		process.exit(1);
	}
}

if (import.meta.main) main();
