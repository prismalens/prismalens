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
	const checks = ["^build", "registry:gen", "prismalens#build"];
	assert.deepEqual(tasks.test.dependsOn, checks);
	assert.deepEqual(tasks["test:e2e"].dependsOn, checks);
	// The web build writes the route tree the typecheck reads.
	assert.deepEqual(tasks.typecheck.dependsOn, [...checks, "build"]);
	assert.deepEqual(tasks["ui:check"].dependsOn, checks);
	const root = read("turbo.json").tasks;
	assert.deepEqual(root.build.dependsOn, ["^build", "registry:gen"]);
	assert.deepEqual(root["@prismalens/frontend#build:gallery"].dependsOn, [
		"^build",
		"registry:gen",
	]);
});

test("the web app has its own index.html and does not depend on TanStack Start", () => {
	const web = manifests.get("@prismalens/frontend");
	const names = Object.keys({ ...web.dependencies, ...web.devDependencies });
	assert.deepEqual(
		names.filter((name) => /^@tanstack\/(react-)?start/.test(name)),
		[],
	);
	assert.ok(existsSync(new URL("apps/web/index.html", ROOT)));
});
