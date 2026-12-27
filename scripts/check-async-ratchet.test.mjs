// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ratchet, readLists, renamed } from "./check-async-ratchet.mjs";

test("ratchet reports a new violating file not in the allowlist", () => {
	assert.deepEqual(
		ratchet({
			allowlist: ["a.ts"],
			flagged: ["a.ts", "b.ts"],
			fix: "fix it",
		}),
		["b.ts: new violation; fix it"],
	);
});

test("ratchet reports a stale allowlist entry that is no longer flagged", () => {
	assert.deepEqual(
		ratchet({
			allowlist: ["a.ts", "b.ts"],
			flagged: ["a.ts"],
			fix: "fix it",
		}),
		["b.ts: no longer needs its allowlist entry; delete it"],
	);
});

test("ratchet reports an allowlist entry added since base", () => {
	assert.deepEqual(
		ratchet({
			allowlist: ["a.ts", "b.ts"],
			flagged: ["a.ts", "b.ts"],
			base: ["a.ts"],
			fix: "fix it",
		}),
		["b.ts: added to the allowlist; the list may only shrink"],
	);
});

test("ratchet returns an empty array when allowlist, flagged, and base match cleanly", () => {
	assert.deepEqual(
		ratchet({
			allowlist: ["a.ts"],
			flagged: ["a.ts"],
			base: ["a.ts", "old.ts"],
			fix: "fix it",
		}),
		[],
	);
});

test("readLists extracts scope, excludes, sync allowlist, and floating allowlist", () => {
	assert.deepEqual(
		readLists({
			plugins: [
				{
					path: "./tools/lint/no-sync-calls.grit",
					includes: [
						"packages/**",
						"!**/dist/**",
						"!packages/api/src/a.ts",
						"!packages/{cli,web}/**",
					],
				},
			],
			overrides: [
				{
					linter: {
						rules: { nursery: { noFloatingPromises: { level: "error" } } },
					},
				},
				{
					includes: ["packages/api/src/b.ts"],
					linter: { rules: { nursery: { noFloatingPromises: "off" } } },
				},
			],
		}),
		{
			scope: ["packages/**"],
			excludes: ["!**/dist/**", "!packages/{cli,web}/**"],
			sync: ["packages/api/src/a.ts"],
			floating: ["packages/api/src/b.ts"],
		},
	);
});

test("readLists throws when biome.json is missing the no-sync-calls plugin", () => {
	assert.throws(
		() =>
			readLists({
				plugins: [],
				overrides: [
					{
						linter: {
							rules: { nursery: { noFloatingPromises: { level: "error" } } },
						},
					},
					{
						includes: [],
						linter: { rules: { nursery: { noFloatingPromises: "off" } } },
					},
				],
			}),
		{ name: "Error", message: "biome.json lost a ratchet entry" },
	);
});

test("a listed file that only moved is no new entry, and a file nobody listed still is", () => {
	const base = renamed(
		["old/a.ts", "b.ts"],
		"R097\told/a.ts\tnew/a.ts\nR100\tother.ts\tmoved.ts\n",
	);
	assert.deepEqual(base, ["new/a.ts", "b.ts"]);
	assert.deepEqual(
		ratchet({
			allowlist: ["b.ts", "moved.ts", "new/a.ts"],
			flagged: ["b.ts", "moved.ts", "new/a.ts"],
			base,
			fix: "fix it",
		}),
		["moved.ts: added to the allowlist; the list may only shrink"],
	);
});
