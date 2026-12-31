// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The migrations, the repository scripts and the registry generator sit outside every workspace, so turbo hashes them only when told to. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { tasks } = JSON.parse(
	readFileSync(new URL("../turbo.json", import.meta.url), "utf8"),
);
const { tasks: web } = JSON.parse(
	readFileSync(new URL("../apps/web/turbo.json", import.meta.url), "utf8"),
);

const MIGRATIONS = "$TURBO_ROOT$/packages/@prismalens/database/prisma/**";
const SCRIPTS = ["mjs", "mts", "json"].map(
	(ext) => `$TURBO_ROOT$/scripts/**/*.${ext}`,
);

test("a changed migration changes the hash of prismalens#build", () => {
	assert.deepEqual(tasks["prismalens#build"].inputs, [
		"$TURBO_DEFAULT$",
		MIGRATIONS,
	]);
});

test("a changed migration or repository script changes the hash of prismalens#typecheck, which checks both", () => {
	assert.deepEqual(tasks["prismalens#typecheck"].inputs, [
		"$TURBO_DEFAULT$",
		MIGRATIONS,
		...SCRIPTS,
	]);
});

test("a changed repository script or registry source changes the hash of the web typecheck, which imports both", () => {
	assert.deepEqual(web.typecheck.inputs, [
		"$TURBO_DEFAULT$",
		...SCRIPTS,
		"$TURBO_ROOT$/tools/registry/src/**",
	]);
});

test("the runtime's cached build leaves out the state file its typecheck writes into the same dist", () => {
	assert.deepEqual(tasks["prismalens#build"].outputs, [
		"dist/**",
		"!dist/tsconfig.tsbuildinfo",
	]);
});

for (const task of ["build", "typecheck", "test"])
	test(`a changed registry generator changes the hash of @prismalens/wire#${task}`, () => {
		assert.deepEqual(tasks[`@prismalens/wire#${task}`], {
			...tasks[task],
			inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/tools/registry/src/**"],
		});
	});
