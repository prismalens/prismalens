// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import type { Manifest, ManifestKind } from "../../../../packages/wire/src/registry/manifest.ts";
import { inspect, inspectText } from "./inspect.ts";

const kind = (k: Partial<ManifestKind>): ManifestKind => ({
	file: "k.ts",
	suffix: ".k.ts",
	about: "",
	refs: {},
	guards: [],
	aliases: [],
	keywords: [],
	...k,
});

const manifest: Manifest = {
	version: 1,
	kinds: {
		surface: kind({
			suffix: ".surface.ts",
			refs: { "words.status": "statusKind", "words.marks": "mark", "words.conditions": "condition" },
		}),
		condition: kind({ suffix: ".conditions.ts" }),
	},
	entries: {
		surface: [
			{
				id: "thread.row",
				file: "src/shell/thread.surface.ts",
				export: "threadRow",
				fields: {
					id: "thread.row",
					label: "Thread actions",
					states: { default: "thread-menu", phone: "thread-list-started", failed: "thread-statuses" },
					data: ["threads.feed", "src/lib/thread-list.ts#threadList"],
					words: { status: ["failed", "done"], marks: ["startedBy"], conditions: ["threads.many"] },
					why: { line: "One row per thread, flat (#1101 decision).", issue: 1101 },
					tests: ["src/components/shell/ThreadTree.test.tsx"],
				},
			},
			{ id: "bare.card", file: "src/bare.surface.ts", export: "bare", fields: { id: "bare.card", label: "Bare", states: { default: "bare", phone: "bare" } } },
		],
		condition: [{ id: "threads.many", file: "src/c.conditions.ts", export: "many", fields: { id: "threads.many" } }],
	},
	gallery: ["thread-menu", "thread-list-started", "thread-statuses", "bare"],
	uses: {},
	closed: {
		statusKind: { file: "src/kit/Status.tsx", members: { failed: { word: "Failed" }, done: { word: "Done" } } },
		mark: { file: "src/kit/marks.ts", members: { startedBy: { label: "Started by" } } },
	},
};

const aria = (gallery: string) => `packages/app/e2e/aria/${gallery}.aria.yml`;
const has = (path: string) => path.includes("thread-statuses");

describe("inspect", () => {
	it("returns an entry's states with their ARIA paths, its data, its words resolved to their sets' words, why and tests", () => {
		expect(inspect(manifest, "thread.row", { aria, exists: has })).toEqual({
			problems: [],
			found: [
				{
					kind: "surface",
					id: "thread.row",
					file: "src/shell/thread.surface.ts",
					label: "Thread actions",
					states: [
						{ name: "default", gallery: "thread-menu", aria: "packages/app/e2e/aria/thread-menu.aria.yml", ariaExists: false },
						{ name: "phone", gallery: "thread-list-started", aria: "packages/app/e2e/aria/thread-list-started.aria.yml", ariaExists: false },
						{ name: "failed", gallery: "thread-statuses", aria: "packages/app/e2e/aria/thread-statuses.aria.yml", ariaExists: true },
					],
					data: ["threads.feed", "src/lib/thread-list.ts#threadList"],
					words: [
						{ field: "status", set: "statusKind", id: "failed", word: "Failed" },
						{ field: "status", set: "statusKind", id: "done", word: "Done" },
						{ field: "marks", set: "mark", id: "startedBy", word: "Started by" },
						{ field: "conditions", set: "condition", id: "threads.many", word: null },
					],
					why: { line: "One row per thread, flat (#1101 decision).", issue: 1101 },
					tests: ["src/components/shell/ThreadTree.test.tsx"],
				},
			],
		});
	});

	it("keeps only the asked state, and names the known ones when the state is not the entry's", () => {
		const one = inspect(manifest, "thread.row", { state: "failed", aria, exists: has });
		expect(one.found[0]?.states.map((s) => s.name)).toEqual(["failed"]);
		expect(inspect(manifest, "thread.row", { state: "gone", aria, exists: has }).problems).toEqual([
			'surface "thread.row" has no state "gone"; it has default, phone, failed',
		]);
	});

	it("reports an entry without the facts as empty, never as missing fields, and an unknown id as a problem", () => {
		const bare = inspect(manifest, "bare.card", { aria, exists: has }).found[0];
		expect([bare?.data, bare?.words, bare?.why, bare?.tests]).toEqual([[], [], null, []]);
		expect(inspect(manifest, "no.such", { aria, exists: has })).toEqual({
			found: [],
			problems: ['no entry "no.such"; `registry ls` lists them'],
		});
	});

	it("prints the entry for a reader in the order a question needs it: why, data, words, tests, then each state's snapshot", () => {
		const r = inspect(manifest, "thread.row", { state: "failed", aria, exists: has });
		expect(inspectText(r.found)).toBe(
			[
				"surface thread.row: Thread actions (src/shell/thread.surface.ts)",
				"  why: One row per thread, flat (#1101 decision). (#1101)",
				"  data: threads.feed, src/lib/thread-list.ts#threadList",
				"  words: status Failed (failed), status Done (done), marks Started by (startedBy), conditions threads.many",
				"  tests: src/components/shell/ThreadTree.test.tsx",
				"  state failed: gallery thread-statuses, aria packages/app/e2e/aria/thread-statuses.aria.yml",
			].join("\n"),
		);
	});

	it("prints each part's reason, the case that draws each state and what each way in does", () => {
		const eye = {
			id: "eye",
			file: "src/eye.surface.ts",
			export: "eye",
			fields: {
				id: "eye",
				label: "Eye",
				states: {},
				parts: { watch: { why: "It wakes the thread.", states: { on: "eye-on" }, reach: { press: "Stops watching" } } },
			},
		};
		const m: Manifest = { ...manifest, entries: { ...manifest.entries, surface: [eye] } };
		const { found } = inspect(m, "eye", { aria, exists: has });
		expect(found[0]?.parts).toEqual([
			{ name: "watch", why: "It wakes the thread.", states: [["on", "eye-on"]], reach: [["press", "Stops watching"]] },
		]);
		expect(inspectText(found).split("\n").slice(-3)).toEqual([
			"  part watch: It wakes the thread.",
			"    states: on (eye-on)",
			"    press: Stops watching",
		]);
	});
});
