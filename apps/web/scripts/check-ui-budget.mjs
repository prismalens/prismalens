// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Checks a design-matrix run: `node scripts/check-ui-budget.mjs <dir>`. Exit 1 on a fault a
 * person meets (GUIDELINES rules 19, 20, 23 to 25, an uncaught error, a fact shown twice), on a
 * state ui-budget.json lists that was not shot, or on a measurement a shot lacks.
 */
import { readFileSync } from "node:fs";
import { factCeiling, factRules, factTotal } from "./fact-repeats.mjs";
import {
	boxFaults,
	focusFaults,
	lookFaults,
	readRun,
	shapeReport,
	stateFaults,
	unmeasured,
} from "./ui-measure.mjs";

const dir = process.argv[2];
if (!dir) {
	console.error("usage: node scripts/check-ui-budget.mjs <matrix dir>");
	process.exit(2);
}
const { states } = JSON.parse(readFileSync("ui-budget.json", "utf8"));
const run = readRun(dir);
const { report, walk } = run;
const fails = [];
const missing = states.filter((s) => !(s in report));
if (missing.length) fails.push(`states not measured: ${missing.join(", ")}`);
const absent = unmeasured(run);
if (absent.length)
	fails.push(
		`not measured: ${absent.join("; ")}; take the matrix again with pnpm ui:shots`,
	);
// The rules read every measurement, so they run only on a run that has them all.
else {
	fails.push(
		...stateFaults(report),
		...focusFaults(walk),
		...boxFaults(report),
		...lookFaults(report),
	);
	// Raising the row is an edit to registry.ratchet.tsv, the operator's call.
	const twice = factTotal(report, factRules("."));
	const ceiling = factCeiling(readFileSync("registry.ratchet.tsv", "utf8"));
	if (twice > ceiling)
		fails.push(
			`facts shown twice: ${ceiling} -> ${twice} (pnpm sim judge-evidence lists them; declare a deliberate repeat in registry/closed/fact.ts)`,
		);
	else if (twice < ceiling)
		console.log(
			`facts shown twice: ${twice}, under the ratchet's ${ceiling}: lower measure/facts in registry.ratchet.tsv`,
		);
	if (Object.keys(report).length) console.log(shapeReport(report).join("\n"));
}
console.log(fails.length ? fails.join("\n") : "ui check: pass");
process.exit(fails.length ? 1 : 0);
