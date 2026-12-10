#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pnpm areas affected <path…>`: the areas a change reaches, or why it reaches all of them.
// `pnpm areas of <path | surface:id>…`: the areas a file, a test file or a registered surface belongs to.
// Areas are the registry's `area` kind (packages/frontend/src/registry/areas, #1419).
import { join } from "node:path";
import { areaOf, areasForPaths, loadAll } from "./lib/areas.mjs";

const [command, ...paths] = process.argv.slice(2);
const ctx = await loadAll(join(import.meta.dirname, ".."));
if (command === "affected")
	console.log(JSON.stringify(areasForPaths(paths, ctx), null, 2));
else if (command === "of")
	console.log(
		JSON.stringify(
			Object.fromEntries(paths.map((p) => [p, areaOf(p, ctx)])),
			null,
			2,
		),
	);
else {
	console.error("usage: pnpm areas affected <path…> | of <path | surface:id>…");
	process.exit(2);
}
