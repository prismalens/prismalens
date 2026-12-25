// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Node floor is one constant (NODE_FLOOR); every place that states it must agree.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	belowNodeFloor,
	NODE_FLOOR,
} from "../packages/@prismalens/config/src/node-floor.mjs";
import { launcherManifest } from "./pack-launcher.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
// Published on their own for older Node, so they state their own range.
const OWN_RANGE = new Set([
	"packages/@prismalens/agent-adapters/package.json",
	"packages/@prismalens/agent-host/package.json",
]);

test("belowNodeFloor refuses 24.14.x and below, accepts 24.15.0 and later, with or without a v", () => {
	const got = Object.fromEntries(
		[
			"24.14.0",
			"v24.14.9",
			"24.9.0",
			"23.99.0",
			"24.15.0",
			"v24.22.1",
			"26.0.0",
		].map((v) => [v, belowNodeFloor(v)]),
	);
	assert.deepEqual(got, {
		"24.14.0": true,
		"v24.14.9": true,
		"24.9.0": true,
		"23.99.0": true,
		"24.15.0": false,
		"v24.22.1": false,
		"26.0.0": false,
	});
});

test("every package.json that declares engines.node (bar those published on their own) states NODE_FLOOR", () => {
	const files = execFileSync(
		"git",
		[
			"ls-files",
			"package.json",
			"packages/*/package.json",
			"packages/@prismalens/*/package.json",
		],
		{ cwd: ROOT, encoding: "utf8" },
	)
		.split("\n")
		.filter((f) => f && !OWN_RANGE.has(f));
	const declared = Object.fromEntries(
		files
			.map((f) => [f, JSON.parse(read(f)).engines?.node])
			.filter(([, node]) => node !== undefined),
	);
	assert.ok(
		Object.keys(declared).length >= 12,
		"too few packages declare engines",
	);
	assert.deepEqual(
		declared,
		Object.fromEntries(
			Object.keys(declared).map((f) => [f, `>=${NODE_FLOOR}`]),
		),
	);
});

test("the launcher manifest, its own check and the docs say the floor", () => {
	const manifest = launcherManifest({ name: "prismalens", version: "1.0.0" });
	assert.equal(manifest.engines.node, `>=${NODE_FLOOR}`);
	const [major, minor] = NODE_FLOOR.split(".");
	// The launcher ships as dependency-free files held to a byte budget, so it carries the floor as literals.
	const entry = read("scripts/launcher/prismalens.mjs");
	assert.ok(
		entry.includes(
			`major < ${major} || (major === ${major} && minor < ${minor})`,
		),
	);
	assert.ok(entry.includes(`Node.js ${NODE_FLOOR} or later`));
	const launcher = read("scripts/launcher/launcher.mjs");
	assert.ok(launcher.includes(`Node.js ${NODE_FLOOR} or later`));
	assert.ok(launcher.includes(`Node ${major}.${minor} or later`));
	for (const file of [
		"README.md",
		"packages/cli/README.md",
		"packages/cli/bin/prismalens.ts",
	])
		assert.match(
			read(file),
			new RegExp(`Node\\.js ${NODE_FLOOR.replaceAll(".", "\\.")} or later`),
			file,
		);
});

test("the runtime doctor's patched floor and .nvmrc are not below the floor", () => {
	const doctor = read("packages/@prismalens/config/src/utils/node-version.ts");
	const patched = /24:\s*"(\d+\.\d+\.\d+)"/.exec(doctor)?.[1];
	assert.ok(patched, "no patched floor for Node 24");
	assert.equal(belowNodeFloor(patched), false);
	assert.equal(read(".nvmrc").trim(), "24");
});
