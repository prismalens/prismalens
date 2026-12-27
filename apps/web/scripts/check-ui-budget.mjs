// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Holds a design-matrix run to ui-budget.json: `node scripts/check-ui-budget.mjs <dir>`.
 * Exit 1 when a state's count rises (contrast fails, small targets, clipped text,
 * sideways scroll, window scroll, long explanations, console errors, other axe findings, visible controls, row
 * heights, titles that move, states with two looks on one page or between pages), when the details box's frame differs, or when the
 * facts shown twice on one screen pass the ratchet's `measure/facts` row (#1101).
 */
import { readFileSync } from "node:fs";
import { factCeiling, factRules, factTotal } from "./fact-repeats.mjs";
import {
	boxFaults,
	heldOn,
	lookFaults,
	measures,
	SHAPE,
	shapeFaults,
	unmeasured,
} from "./ui-measure.mjs";

const dir = process.argv[2];
if (!dir) {
	console.error("usage: node scripts/check-ui-budget.mjs <matrix dir>");
	process.exit(2);
}
const budget = JSON.parse(readFileSync("ui-budget.json", "utf8"));
if (!heldOn(budget, process.platform)) {
	console.log(
		`ui budget: measured on ${budget.platform}; a ${process.platform} run is not held to it`,
	);
	process.exit(0);
}
const now = measures(dir);
const fails = [];
for (const [state, m] of Object.entries(now)) {
	// Every state, listed or not, holds long explanations at 0.
	if (m.longText > 0) fails.push(`${state} longText: 0 -> ${m.longText}`);
	const ceiling = budget.states[state];
	// Rule 20 holds every state, listed or not: no window may scroll whole.
	if (!ceiling) {
		if (m.windowScroll > 0)
			fails.push(`${state} windowScroll: 0 -> ${m.windowScroll}`);
		continue;
	}
	for (const [field, value] of Object.entries(m))
		if (
			field !== "longText" &&
			!SHAPE.includes(field) &&
			value > (ceiling[field] ?? 0)
		)
			fails.push(`${state} ${field}: ${ceiling[field] ?? 0} -> ${value}`);
}
const missing = Object.keys(budget.states).filter((s) => !(s in now));
if (missing.length) fails.push(`states not measured: ${missing.join(", ")}`);
const { report } = JSON.parse(readFileSync(`${dir}/matrix.json`, "utf8"));
const absent = unmeasured(report);
if (absent.length)
	fails.push(
		`not measured: ${absent.join(", ")}; take the matrix again with pnpm ui:shots`,
	);
fails.push(
	...shapeFaults(now, budget.shape),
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
console.log(fails.length ? fails.join("\n") : "ui budget: pass");
process.exit(fails.length ? 1 : 0);
