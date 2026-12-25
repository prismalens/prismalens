// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnedCommands } from "./check-spawn-hidden.mjs";

const manifest = JSON.parse(
	readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), "system-tools.json"),
		"utf8",
	),
);

test("every command product code spawns by name is in scripts/system-tools.json, so the minimal-PATH spec launches it", () => {
	const missing = spawnedCommands().filter((c) => !(c in manifest.tools));
	assert.deepEqual(missing, []);
});

test("a command looked up on PATH or in the Windows folder before it is spawned counts as spawned by name", () => {
	const found = spawnedCommands();
	assert.deepEqual(
		["cmd.exe", "explorer.exe", "git", "ps", "taskkill"].filter(
			(c) => !found.includes(c),
		),
		[],
	);
});

test("every system-tools.json entry names known platforms, and one run on none says why", () => {
	for (const [name, tool] of Object.entries(manifest.tools)) {
		assert.deepEqual(
			tool.platforms.filter((p) => !["linux", "darwin", "win32"].includes(p)),
			[],
			name,
		);
		if (tool.platforms.length === 0) assert.match(tool.why ?? "", /\w/, name);
	}
});
