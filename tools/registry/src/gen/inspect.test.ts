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
				},
			},
			{ id: "bare.card", file: "src/bare.surface.ts", export: "bare", fields: { id: "bare.card", label: "Bare", states: { default: "bare", phone: "bare" } } },
		],
		condition: [{ id: "threads.many", file: "src/c.conditions.ts", export: "many", fields: { id: "threads.many" } }],
	},
	gallery: ["thread-menu", "thread-list-started", "thread-statuses", "bare"],
	uses: {},
};

describe("inspect", () => {
	it("returns an entry's file, label and gallery states", () => {
		expect(inspect(manifest, "thread.row")).toEqual({
			problems: [],
			found: [
				{
					kind: "surface",
					id: "thread.row",
					file: "src/shell/thread.surface.ts",
					label: "Thread actions",
					states: [
						{ name: "default", gallery: "thread-menu" },
						{ name: "phone", gallery: "thread-list-started" },
						{ name: "failed", gallery: "thread-statuses" },
					],
				},
			],
		});
	});

	it("keeps only the asked state, and names the known ones when the state is not the entry's", () => {
		const one = inspect(manifest, "thread.row", { state: "failed" });
		expect(one.found[0]?.states.map((s) => s.name)).toEqual(["failed"]);
		expect(inspect(manifest, "thread.row", { state: "gone" }).problems).toEqual([
			'surface "thread.row" has no state "gone"; it has default, phone, failed',
		]);
	});

	it("reports an unknown id as a problem", () => {
		expect(inspect(manifest, "no.such")).toEqual({
			found: [],
			problems: ['no entry "no.such"; `registry ls` lists them'],
		});
	});

	it("prints the entry, then each state", () => {
		const r = inspect(manifest, "thread.row", { state: "failed" });
		expect(inspectText(r.found)).toBe(
			[
				"surface thread.row: Thread actions (src/shell/thread.surface.ts)",
				"  state failed: gallery thread-statuses",
			].join("\n"),
		);
	});
});
