// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The migrations and the registry generator sit outside every workspace, so turbo hashes them only when told to. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { tasks } = JSON.parse(
	readFileSync(new URL("../turbo.json", import.meta.url), "utf8"),
);

for (const task of ["prismalens#build", "prismalens#typecheck"])
	test(`a changed migration changes the hash of ${task}`, () => {
		assert.deepEqual(tasks[task].inputs, [
			"$TURBO_DEFAULT$",
			"$TURBO_ROOT$/packages/@prismalens/database/prisma/**",
		]);
	});

for (const task of ["build", "typecheck", "test"])
	test(`a changed registry generator changes the hash of @prismalens/wire#${task}`, () => {
		assert.deepEqual(tasks[`@prismalens/wire#${task}`], {
			...tasks[task],
			inputs: ["$TURBO_DEFAULT$", "$TURBO_ROOT$/tools/registry/src/**"],
		});
	});
