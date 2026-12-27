// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** What a web or API edit can rebuild, read from the manifests turbo builds its graph from. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const ROOT = new URL("../", import.meta.url);
const read = (/** @type {string} */ path) =>
	JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));
const manifests = new Map(
	["apps", "packages"]
		.flatMap((dir) =>
			readdirSync(new URL(`${dir}/`, ROOT)).map(
				(name) => `${dir}/${name}/package.json`,
			),
		)
		.filter((path) => existsSync(new URL(path, ROOT)))
		.map((path) => {
			const manifest = read(path);
			return [manifest.name, manifest];
		}),
);

/** Every workspace `name` reaches, through dev dependencies too, as turbo's `^` does. */
function closure(/** @type {string} */ name, seen = new Set()) {
	const m = manifests.get(name);
	for (const dep of Object.keys({
		...m.dependencies,
		...m.devDependencies,
		...m.optionalDependencies,
		...m.peerDependencies,
	}))
		if (manifests.has(dep) && !seen.has(dep)) closure(dep, seen.add(dep));
	return [...seen].sort();
}

test("the web app depends on two workspaces and the API on three, neither on the other", () => {
	assert.deepEqual(closure("@prismalens/frontend"), [
		"@prismalens/agent-host",
		"@prismalens/wire",
	]);
	assert.deepEqual(closure("prismalens"), [
		"@prismalens/agent-adapters",
		"@prismalens/agent-host",
		"@prismalens/wire",
	]);
});

test("the web build leaves the API out, and the web checks that read it build it first", () => {
	const { tasks } = read("apps/web/turbo.json");
	assert.deepEqual(Object.keys(tasks).sort(), [
		"test",
		"test:e2e",
		"typecheck",
		"ui:check",
	]);
	for (const name of Object.keys(tasks))
		assert.deepEqual(
			tasks[name].dependsOn,
			["^build", "registry:gen", "prismalens#build"],
			name,
		);
});

test("a migration changes the API build's hash", () => {
	assert.deepEqual(read("turbo.json").tasks["prismalens#build"].inputs, [
		"$TURBO_DEFAULT$",
		"$TURBO_ROOT$/packages/@prismalens/database/prisma/**",
	]);
});
