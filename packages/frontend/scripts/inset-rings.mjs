// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Prints each `inset 0 0 0 1px` ring outside a `--shadow-*` declaration, as file:line: text.
// A ring is an edge (GUIDELINES rule 14), except inside an elevation token's value. Args: CSS files.
import { readFileSync } from "node:fs";
import postcss from "postcss";

const RING = /inset\s+0\s+0\s+0\s+1px/;
for (const file of process.argv.slice(2)) {
	postcss.parse(readFileSync(file, "utf8"), { from: file }).walkDecls((d) => {
		if (d.prop.startsWith("--shadow-") || !RING.test(d.value)) return;
		console.log(`${file}:${d.source?.start?.line}: ${d.prop}: ${d.value}`);
	});
}
