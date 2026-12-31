// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { firstPaintChunks } from "./chunk-plan.ts";

const MODULES: Record<string, { isEntry?: boolean; imports: string[] }> = {
	"/app/index.html": { isEntry: true, imports: ["/app/src/main.tsx"] },
	"/app/src/main.tsx": { imports: ["/app/src/router.tsx"] },
	"/app/src/router.tsx": { imports: [] },
};

const graph = {
	getModuleInfo: (id: string) => {
		const m = MODULES[id];
		if (!m) return null;
		return {
			isEntry: !!m.isEntry,
			importers: Object.keys(MODULES).filter((k) =>
				MODULES[k]?.imports.includes(id),
			),
			dynamicImporters: [],
			importedIds: m.imports,
		};
	},
};

describe("the chunk plan under an HTML entry", () => {
	it("leaves the HTML's own module in the index chunk and puts what it imports in the shell", () => {
		const named = (id: string) =>
			firstPaintChunks([]).map((group) => group.name(id, graph));
		expect(named("/app/src/main.tsx")).toEqual([null, null, null, null]);
		expect(named("/app/src/router.tsx")).toEqual(["shell", null, null, null]);
	});
});
