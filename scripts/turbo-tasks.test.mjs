// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generate } from "../packages/wire/scripts/generate.mjs";

// Its tests run the api's seed scripts, which import the runtime from its dist: beside its own build that file can be missing.
test("the runtime's tests start after its own build", () => {
	const { tasks } = JSON.parse(
		readFileSync(new URL("../turbo.json", import.meta.url), "utf8"),
	);
	assert.deepEqual(tasks["prismalens#test"].dependsOn, [
		"build",
		"^build",
		"db:generate",
	]);
});

test("wire's build generates the registry once: itself when run directly, as turbo's registry:gen before it otherwise", () => {
	const read = (path) =>
		JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
	const { scripts } = read("../packages/wire/package.json");
	assert.match(scripts.build, /^node scripts\/generate\.mjs && tsc && /);
	assert.doesNotMatch(scripts.build, /registry:gen/);
	assert.ok(
		read("../turbo.json").tasks["@prismalens/wire#build"].dependsOn.includes(
			"registry:gen",
		),
	);

	const ran = [];
	generate({ env: {}, run: (command) => ran.push(command) });
	assert.deepEqual(ran, ["pnpm run registry:gen"]);
	generate({ env: { TURBO_HASH: "7d2a" }, run: (c) => ran.push(c) });
	assert.deepEqual(ran, ["pnpm run registry:gen"]);
});
