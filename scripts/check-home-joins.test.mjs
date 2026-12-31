// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { rawHomeJoins } from "./check-home-joins.mjs";

test("flags joins and resolves with a raw home as their first argument", () => {
	const source = [
		'join(getAppDataDir(), "x")',
		'path.resolve(ensureAppDataDir(), "x")',
		'join(config.getAppDataDir(), "x")',
		'path.join(homePaths().home, "x")',
		"resolve(getAppDataDir())",
		'join(dir, "x")',
	].join("\n");
	assert.deepEqual(rawHomeJoins(source), [1, 2, 3, 4]);
});

test("reports the starting line of a multiline home join", () => {
	assert.deepEqual(
		rawHomeJoins('a\nconst x = join(\n\tgetAppDataDir(),\n\t"x");'),
		[2],
	);
});

test("the repository uses homeTree for paths in the home", () => {
	const script = join(
		dirname(fileURLToPath(import.meta.url)),
		"check-home-joins.mjs",
	);
	const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(
		result.stdout.trim(),
		"home-joins: every path in the home comes from homeTree",
	);
});
