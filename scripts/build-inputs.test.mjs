// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The migrations sit outside the runtime workspace, so turbo hashes them only when told to. */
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
