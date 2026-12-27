// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Writes ui-budget.json from design-matrix runs: `node scripts/ui-budget.mjs <dir>...`.
 * Each ceiling is the highest of those runs, so a count that varies by a row between
 * runs does not fail the next one. Raising one is an edit to the file with a
 * reason in the PR; the check then holds every later run to it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { measures, SHAPE, unmeasured } from "./ui-measure.mjs";

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
	console.error("usage: node scripts/ui-budget.mjs <matrix dir>...");
	process.exit(2);
}
for (const dir of dirs) {
	const { report } = JSON.parse(readFileSync(`${dir}/matrix.json`, "utf8"));
	const absent = unmeasured(report);
	if (absent.length === 0) continue;
	console.error(
		`${dir} did not measure ${absent.join(", ")}; take the matrix again with pnpm ui:shots`,
	);
	process.exit(1);
}
const previous = existsSync("ui-budget.json")
	? JSON.parse(readFileSync("ui-budget.json", "utf8"))
	: {};
function highest(runs) {
	const out = {};
	for (const run of runs)
		for (const [state, m] of Object.entries(run)) {
			out[state] ??= {};
			for (const [field, value] of Object.entries(m))
				out[state][field] = Math.max(out[state][field] ?? 0, value);
		}
	return out;
}

const all = highest(dirs.map(measures));
const pick = (keep) =>
	Object.fromEntries(
		Object.entries(all).map(([state, m]) => [
			state,
			Object.fromEntries(Object.entries(m).filter(keep)),
		]),
	);
const over = pick(([f, v]) => SHAPE.includes(f) && v > 0);

const budget = {
	$comment:
		"Per-state ceilings from the design matrix (pnpm ui:shots). A run fails when any number rises; raise one only with a reason in the PR. design/GUIDELINES.md lists each field.",
	// The OS these counts were measured on; check-ui-budget.mjs holds only runs there.
	platform: process.platform,
	rules: previous.rules ?? {
		emptyCopyWords: 5,
		oneStatePerRow: true,
		minContrast: 4.5,
		minTarget: 24,
	},
	// Every state not listed here is held at 0 (rules 22 to 24).
	shape: Object.fromEntries(
		Object.entries(over).filter(([, m]) => Object.keys(m).length > 0),
	),
	states: pick(([f]) => f !== "longText" && !SHAPE.includes(f)),
};
writeFileSync("ui-budget.json", `${JSON.stringify(budget, null, "\t")}\n`);
console.log(
	`${Object.keys(budget.states).length} states written to ui-budget.json`,
);
