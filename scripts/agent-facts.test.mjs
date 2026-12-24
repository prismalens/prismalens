// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	diffSection,
	factsFile,
	hunks,
	isQuiet,
	moveVerifiedAt,
	pinnedAt,
	sortStale,
	stale,
} from "./agent-facts.mjs";

const fact = (via, cli, adapter) =>
	via === "probe"
		? { value: true, via }
		: { value: true, via, verifiedAt: { cli, adapter } };
/** A copy of `staleFacts` from the agent host, so this test needs no build: source facts only. */
const staleFacts = (facts, at) =>
	Object.entries(facts ?? {})
		.filter(([, f]) => f.verifiedAt)
		.filter(
			([, f]) =>
				f.verifiedAt.cli !== at.cli || f.verifiedAt.adapter !== at.adapter,
		)
		.map(
			([name, f]) =>
				`${name} (${f.via}, checked on cli ${f.verifiedAt.cli}${f.verifiedAt.adapter ? `, adapter ${f.verifiedAt.adapter}` : ""})`,
		);

const registry = {
	"claude-code": {
		id: "claude-code",
		channel: { npm: "@anthropic-ai/claude-code" },
		adapterPackage: "@agentclientprotocol/claude-agent-acp",
		facts: {
			images: fact("probe", "2.1.318", "0.100.0"),
			subagentsOnStop: {
				...fact("source", "2.1.318", "0.99.0"),
				where: "src/acp-agent.ts cancel",
			},
		},
	},
	opencode: {
		id: "opencode",
		channel: { npm: "opencode-ai" },
		facts: { images: fact("probe", "0.60.0", null) },
	},
	local: { id: "local" },
};
const pins = {
	"@anthropic-ai/claude-code": "2.1.318",
	"opencode-ai": "0.60.0",
};
const adapters = { "@agentclientprotocol/claude-agent-acp": "0.100.0" };

test("quiet moves classify real stale rows by their CLI and adapter packages", () => {
	const rows = stale(registry, pins, adapters, staleFacts);
	assert.deepEqual(rows[0].channel, { npm: "@anthropic-ai/claude-code" });
	assert.equal(rows[0].adapterPackage, "@agentclientprotocol/claude-agent-acp");
	const moves = [
		{
			package: "@agentclientprotocol/claude-agent-acp",
			current: "0.99.0",
			version: "0.100.0",
		},
	];
	assert.deepEqual(sortStale(rows, moves, new Set([moves[0].package])), {
		moved: rows,
		held: [],
	});
	assert.deepEqual(sortStale(rows, moves, new Set()), {
		moved: [],
		held: rows,
	});
	assert.deepEqual(sortStale(rows, [], new Set()), { moved: [], held: rows });
});

test("patchless source files are unproven while patchless fixtures are skipped", () => {
	assert.equal(isQuiet([{ filename: "test/fixtures/a.bin" }]), true);
	assert.equal(isQuiet([{ filename: "src/logo.png" }]), false);
	assert.equal(isQuiet([{ filename: "src/large.ts", patch: "" }]), false);
});

test("quiet diffs exclude watched changes and incomplete comparisons", () => {
	const watched = "@@ -1 +1 @@\n-old\n+cancel session";
	assert.equal(isQuiet(null), false);
	assert.equal(
		isQuiet(Array.from({ length: 300 }, () => ({ filename: "src/a.ts" }))),
		false,
	);
	assert.equal(isQuiet([{ filename: "src/a.ts", patch: watched }]), false);
	assert.equal(
		isQuiet([
			{ filename: "tests/a.ts", patch: watched },
			{ filename: "src/a.ts", patch: "@@ -1 +1 @@\n-old\n+new" },
		]),
		true,
	);
});

test("moving verified versions preserves nested fact values and rejects missing facts", () => {
	const source =
		'facts: { stop: { value: { nested: "}" }, verifiedAt: { cli: "1", adapter: null } }, other: true }';
	assert.equal(
		moveVerifiedAt(source, ["stop"], { cli: "2", adapter: "3" }),
		'facts: { stop: { value: { nested: "}" }, verifiedAt: { cli: "2", adapter: "3" } }, other: true }',
	);
	assert.throws(
		() => moveVerifiedAt(source, ["missing"], { cli: "2", adapter: null }),
		{ message: "no verifiedAt for fact missing" },
	);
	assert.throws(
		() =>
			moveVerifiedAt("facts: { stop: { value: true } }", ["stop"], {
				cli: "2",
				adapter: null,
			}),
		{ message: "no verifiedAt for fact stop" },
	);
	assert.equal(
		factsFile("opencode"),
		"packages/@prismalens/agent-host/src/registry/agents/opencode.ts",
	);
});

test("a row's facts are due on its CLI pin and, for an adapter row, its adapter pin", () => {
	assert.deepEqual(
		[
			pinnedAt(registry["claude-code"], pins, adapters),
			pinnedAt(registry.opencode, pins, adapters),
			pinnedAt(registry.local, pins, adapters),
		],
		[
			{ cli: "2.1.318", adapter: "0.100.0" },
			{ cli: "0.60.0", adapter: null },
			null,
		],
	);
});

test("only a fact checked on other versions than its row's pins is stale, with the file it was read in", () => {
	const rows = stale(registry, pins, adapters, staleFacts);
	assert.deepEqual(
		rows.map(({ id, facts }) => [id, facts]),
		[
			[
				"claude-code",
				["subagentsOnStop (source, checked on cli 2.1.318, adapter 0.99.0)"],
			],
		],
	);
	assert.equal(rows[0].defs.subagentsOnStop.where, "src/acp-agent.ts cancel");
});

const PATCH = [
	"@@ -1,3 +1,3 @@",
	" const a = 1;",
	"-const b = 2;",
	"+const b = 3;",
	"@@ -10,3 +10,4 @@ class Agent {",
	"   async cancel(params) {",
	"+    this.subagents.stopAll();",
	"   }",
	"@@ -20,2 +21,2 @@",
	"-  // the session ends here",
	"+  // it ends here",
].join("\n");

test("hunks keeps those whose changed lines touch cancel, session or sub-agent code, not context lines", () => {
	assert.deepEqual(hunks(PATCH), [
		"@@ -10,3 +10,4 @@ class Agent {\n   async cancel(params) {\n+    this.subagents.stopAll();\n   }",
		"@@ -20,2 +21,2 @@\n-  // the session ends here\n+  // it ends here",
	]);
});

test("a diff section lists matching files, skips tests and lockfiles, and says when there is no source", () => {
	const files = [
		{ filename: "src/acp-agent.ts", patch: PATCH },
		{ filename: "src/acp-agent.test.ts", patch: PATCH },
		{ filename: "package-lock.json", patch: PATCH },
		{ filename: "README.md", patch: "@@ -1 +1 @@\n-old\n+new" },
	];
	const out = diffSection(
		"@agentclientprotocol/claude-agent-acp",
		"0.99.0",
		"0.100.0",
		files,
		"https://example.test/compare",
	);
	assert.match(
		out,
		/^#### `@agentclientprotocol\/claude-agent-acp` 0\.99\.0 → 0\.100\.0: hunks touching cancel, session or sub-agent code$/m,
	);
	assert.match(
		out,
		/^1 of 4 changed files match\. Full diff: https:\/\/example\.test\/compare$/m,
	);
	assert.deepEqual(
		[...out.matchAll(/<code>([^<]+)<\/code>: (\d+) hunks?/g)].map((m) => [
			m[1],
			m[2],
		]),
		[["src/acp-agent.ts", "2"]],
	);
	assert.equal(
		diffSection("@anthropic-ai/claude-code", "2.1.317", "2.1.318", null),
		"#### `@anthropic-ai/claude-code` 2.1.317 → 2.1.318: hunks touching cancel, session or sub-agent code\n\nNo public source to diff; read its release notes.",
	);
});

test("a diff section puts code before docs and shows at most four hunks a file, pointing to the rest", () => {
	const many = Array.from(
		{ length: 8 },
		(_, i) => `@@ -${i},1 +${i},1 @@\n-old cancel ${i}\n+new cancel ${i}`,
	).join("\n");
	const out = diffSection(
		"pkg",
		"1.0.0",
		"1.1.0",
		[
			{ filename: "CHANGELOG.md", patch: "@@ -1 +1 @@\n-x\n+fix session load" },
			{ filename: "src/agent.ts", patch: many },
		],
		"https://example.test/compare",
	);
	assert.deepEqual(
		[...out.matchAll(/<code>([^<]+)<\/code>/g)].map((m) => m[1]),
		["src/agent.ts", "CHANGELOG.md"],
	);
	assert.equal((out.match(/^\+new cancel \d$/gm) ?? []).length, 4);
	assert.match(out, /^4 more in the compare\.$/m);
});
