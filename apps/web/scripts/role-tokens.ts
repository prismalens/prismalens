// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Writes the colour roles of src/styles/colors.ts into tokens.css between its markers.
// --check fails when the block drifts from the table; --contrast prints the AA table and fails on a miss.
import { readFileSync, writeFileSync } from "node:fs";
import { roleCss } from "../src/styles/colors.ts";
import { contrastTable } from "../src/styles/role-contrast.ts";

const file = new URL("../src/styles/tokens.css", import.meta.url);
const BEGIN =
	"/* roles:begin, written by scripts/role-tokens.ts from styles/colors.ts */";
const END = "/* roles:end */";
const css = readFileSync(file, "utf8");
const at = css.indexOf(BEGIN);
const to = css.indexOf(END);
if (at < 0 || to < at)
	throw new Error(`tokens.css has no ${BEGIN} ... ${END} block`);
const want = roleCss();
// Biome may wrap a long shadow anywhere, inside oklch() too, so only tokens are compared.
const squash = (s: string) =>
	s
		.replace(/\s+/g, " ")
		.replace(/\s*([(),:;{}])\s*/g, "$1")
		.trim();

if (process.argv.includes("--contrast")) {
	let fails = 0;
	for (const mode of ["light", "dark"] as const) {
		const rows = contrastTable(mode);
		fails += rows.filter((r) => !r.pass).length;
		console.log(
			`\n${mode}: ${rows.filter((r) => r.pass).length}/${rows.length} pass\n`,
		);
		console.log("| Pair | Ratio | Needs |\n| :- | -: | -: |");
		for (const r of rows)
			console.log(
				`| ${r.pair} | ${r.ratio.toFixed(2)}${r.pass ? "" : " FAIL"} | ${r.min} |`,
			);
	}
	if (fails) process.exit(1);
} else if (process.argv.includes("--check")) {
	if (squash(css.slice(at + BEGIN.length, to)) !== squash(want)) {
		console.error(
			"tokens.css colour roles drift from styles/colors.ts: run `node scripts/role-tokens.ts`.",
		);
		process.exit(1);
	}
	console.log("ok   tokens.css colour roles match styles/colors.ts");
} else {
	writeFileSync(
		file,
		`${css.slice(0, at + BEGIN.length)}\n${want}\n${css.slice(to)}`,
	);
}
