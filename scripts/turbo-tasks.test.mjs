// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Its tests run the api's seed scripts, which import @prismalens/database from its dist: beside its own build that file can be missing.
test("the database's tests start after its own build", () => {
	const { tasks } = JSON.parse(
		readFileSync(new URL("../turbo.json", import.meta.url), "utf8"),
	);
	assert.deepEqual(tasks["@prismalens/database#test"].dependsOn, [
		"build",
		"^build",
		"db:generate",
	]);
});
