// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	DIRS,
	HARNESS,
	spawnedCommands,
	TOOLS,
	unhidden,
} from "./check-spawn-hidden.mjs";

const manifest = JSON.parse(
	readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), "system-tools.json"),
		"utf8",
	),
);

test("the check reads the server, each published or shared package, the registry tool and the sim, once each", () => {
	assert.deepEqual([...DIRS].sort(), [
		"apps/runtime/src",
		"packages/agent-adapters/src",
		"packages/agent-host/src",
		"packages/wire/src",
		"scripts/sim",
		"tools/registry/src",
	]);
});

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

test("the browser harness launchers hide every child, the pl up one included", () => {
	assert.deepEqual(
		[
			"scripts/pl-up-e2e.mjs",
			"apps/web/playwright.config.ts",
			"apps/web/e2e/pair.setup.ts",
		].filter((f) => !HARNESS.includes(f)),
		[],
	);
	assert.deepEqual(unhidden(HARNESS), []);
});

test("a call and an inline program that start a child without windowsHide are both named", () => {
	const file = join(mkdtempSync(join(tmpdir(), "spawn-hidden-")), "a.mjs");
	writeFileSync(
		file,
		[
			'import { spawn } from "node:child_process";',
			'spawn("pl", ["up"], { stdio: "pipe" });',
			`spawn("node", ["-e", 'require("node:child_process").execFileSync("taskkill")'], { windowsHide: true });`,
			`spawn("node", ["-e", 'require("node:child_process").execFileSync("taskkill",[],{windowsHide:true})'], { windowsHide: true });`,
		].join("\n"),
	);
	assert.deepEqual(unhidden([file]), [
		`${file}:2: spawn(…) without windowsHide: true`,
		`${file}:3: a child process in an inline program without windowsHide: true`,
	]);
});

test("the build and proof tools hide every child, and only they may state a window on purpose", () => {
	assert.deepEqual(unhidden(TOOLS), []);
	const file = join(mkdtempSync(join(tmpdir(), "spawn-hidden-")), "a.mjs");
	writeFileSync(
		file,
		[
			'import { spawn } from "node:child_process";',
			'spawn("electron", [], { windowsHide: false });',
		].join("\n"),
	);
	assert.deepEqual(unhidden([file]), [
		`${file}:2: spawn(…) without windowsHide: true`,
	]);
});
