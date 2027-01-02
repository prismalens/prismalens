// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GuardCtx, ManifestEntry } from "@prismalens/wire/registry";
import { describe, expect, it } from "vitest";
import { statedIfDrawn } from "./guards";

function composite(id: string, module: string): ManifestEntry {
	return {
		id,
		file: `src/components/ui/${id}.behaviour.ts`,
		export: id,
		fields: { class: "composite", owner: { module, export: "Part" } },
	};
}

function ctx(entries: readonly ManifestEntry[]): GuardCtx {
	return {
		kind: "behaviour",
		manifest: {
			version: 1,
			kinds: {},
			entries: { behaviour: entries },
			gallery: [],
			uses: {},
		},
		entries,
		live: () => new Map(),
	};
}

describe("a composite drawn by stories", () => {
	it("stated passes a composite with no gallery states whose owner has a stories file beside it, and fails one that has none", () => {
		expect(
			statedIfDrawn.check(
				ctx([composite("ui-menu", "src/components/ui/menu.tsx")]),
			),
		).toEqual([]);
		expect(
			statedIfDrawn.check(
				ctx([composite("ui-button", "src/components/ui/button.tsx")]),
			),
		).toEqual(['behaviour "ui-button" is a composite with no states']);
	});
});
