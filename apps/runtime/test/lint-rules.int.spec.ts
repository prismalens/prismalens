// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

// Spawns Biome, which loads its plugins cold; the 3x rule would leave it 1 s, too tight for a slow runner.
vi.setConfig({ testTimeout: 10_000 });

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** Biome on the rule fixtures: `file:line` of every plugin diagnostic. */
function flagged(): string[] {
	let out: string;
	try {
		out = execFileSync(
			process.execPath,
			[
				join(ROOT, "node_modules/@biomejs/biome/bin/biome"),
				"lint",
				"--config-path=tools/lint/fixtures.biome.json",
				"--max-diagnostics=100",
				"tools/lint/fixtures",
			],
			{ cwd: ROOT, encoding: "utf8", stdio: "pipe" },
		);
	} catch (e) {
		const { stdout, stderr } = e as { stdout: string; stderr: string };
		out = `${stdout}\n${stderr}`;
	}
	// Biome gives no order between a file's diagnostics.
	return [...out.matchAll(/fixtures.([\w.-]+):(\d+):\d+ plugin/g)]
		.sort((a, b) => Number(a[2]) - Number(b[2]))
		.map((m) => `${m[1]}:${m[2]}`);
}

it("no-direct-clock flags each direct clock and kill call, and nothing it allows (#1154)", () => {
	expect(flagged().filter((f) => f.startsWith("direct-clock.ts"))).toEqual([
		"direct-clock.ts:2",
		"direct-clock.ts:3",
		"direct-clock.ts:4",
	]);
});

it("no-direct-timers flags each direct clear of a timer, and none of clock's own (#1334)", () => {
	expect(flagged().filter((f) => f.startsWith("direct-timers.ts"))).toEqual([
		"direct-timers.ts:2",
		"direct-timers.ts:3",
		"direct-timers.ts:4",
		"direct-timers.ts:5",
	]);
});

it("small-spec-no-child-process flags a value import of child_process, not a type import (#1154)", () => {
	expect(
		flagged().filter((f) => f.startsWith("small-spec-child-process.ts")),
	).toEqual(["small-spec-child-process.ts:2", "small-spec-child-process.ts:3"]);
});

it("no-bare-file-move flags a rename or delete imported from Node, not one from held-files", () => {
	expect(flagged().filter((f) => f.startsWith("bare-file-move.ts"))).toEqual([
		"bare-file-move.ts:2",
		"bare-file-move.ts:3",
		"bare-file-move.ts:4",
		"bare-file-move.ts:5",
	]);
});

it("no-sync-calls flags each sync child process and fs call, not the async forms or killProcessTree's sync branch (#1605)", () => {
	expect(flagged().filter((f) => f.startsWith("sync-calls.ts"))).toEqual([
		"sync-calls.ts:2",
		"sync-calls.ts:3",
		"sync-calls.ts:4",
		"sync-calls.ts:5",
		"sync-calls.ts:6",
		"sync-calls.ts:7",
		"sync-calls.ts:8",
		"sync-calls.ts:9",
	]);
});

it("no-bare-program flags a program started by bare name, on either side of a condition, and no full path", () => {
	expect(flagged().filter((f) => f.startsWith("bare-program.ts"))).toEqual([
		"bare-program.ts:6",
		"bare-program.ts:7",
		"bare-program.ts:8",
		"bare-program.ts:9",
	]);
});

it("store-queries-in-stores flags the query primitives, the store's internals and its connections outside a store, imported, re-exported or loaded late, in either quote and extension, and not Database, the bridge or a store's own functions", () => {
	expect(flagged().filter((f) => f.startsWith("store-query-outside.ts"))).toEqual([
		"store-query-outside.ts:2",
		"store-query-outside.ts:3",
		"store-query-outside.ts:4",
		"store-query-outside.ts:5",
		"store-query-outside.ts:6",
		"store-query-outside.ts:7",
		"store-query-outside.ts:8",
		"store-query-outside.ts:9",
	]);
});

it("store-no-client flags a client, Database, the bridge, PrismaService, the store's internals, its connections and a node: module in a store, imported, re-exported or loaded late, and not a type or the query primitives", () => {
	expect(flagged().filter((f) => f.startsWith("store-client-inside.ts"))).toEqual([
		"store-client-inside.ts:2",
		"store-client-inside.ts:3",
		"store-client-inside.ts:4",
		"store-client-inside.ts:5",
		"store-client-inside.ts:6",
		"store-client-inside.ts:7",
		"store-client-inside.ts:8",
		"store-client-inside.ts:9",
		"store-client-inside.ts:10",
		"store-client-inside.ts:11",
		"store-client-inside.ts:12",
	]);
});
