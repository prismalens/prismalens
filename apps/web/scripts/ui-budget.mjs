// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Writes the states a design-matrix run must hold to ui-budget.json, from complete runs:
 * `node scripts/ui-budget.mjs <dir>...`. It names each state the file had and no run shot.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readRun, unmeasured } from "./ui-measure.mjs";

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
	console.error("usage: node scripts/ui-budget.mjs <matrix dir>...");
	process.exit(2);
}
const states = new Set();
for (const dir of dirs) {
	const run = readRun(dir);
	const absent = unmeasured(run);
	if (Object.keys(run.report).length === 0) absent.push("any state");
	if (absent.length) {
		console.error(
			`${dir} did not measure ${absent.join("; ")}; take the matrix again with pnpm ui:shots`,
		);
		process.exit(1);
	}
	for (const state of Object.keys(run.report)) states.add(state);
}
const previous = existsSync("ui-budget.json")
	? JSON.parse(readFileSync("ui-budget.json", "utf8"))
	: { states: [] };
const dropped = previous.states.filter((s) => !states.has(s));
if (dropped.length) console.log(`no longer required: ${dropped.join(", ")}`);
writeFileSync(
	"ui-budget.json",
	`${JSON.stringify({ $comment: previous.$comment, states: [...states].sort() }, null, "\t")}\n`,
);
console.log(`${states.size} states written to ui-budget.json`);
