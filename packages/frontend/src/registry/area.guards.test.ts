// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GuardCtx, Manifest, ManifestEntry } from "@prismalens/registry";
import { describe, expect, it } from "vitest";
import { areaCases, areaParents, areaRoots } from "./guards";
import manifestText from "./registry.manifest.json?raw";

const committed = JSON.parse(manifestText) as Manifest;
const area = (id: string, roots: string[]): ManifestEntry => ({
	id,
	file: `src/registry/areas/${id.split("/")[0]}.areas.ts`,
	export: id,
	fields: { id, label: id, roots },
});
/** The committed areas, with `swap` replacing or adding entries by id and `drop` removing them. */
function ctx(swap: ManifestEntry[] = [], drop: string[] = []): GuardCtx {
	const byId = new Map(
		(committed.entries.area ?? []).map((e) => [e.id, e] as const),
	);
	for (const id of drop) byId.delete(id);
	for (const e of swap) byId.set(e.id, e);
	const entries = [...byId.values()];
	return {
		kind: "area",
		manifest: { ...committed, entries: { ...committed.entries, area: entries } },
		entries,
		live: () => new Map(),
	};
}

describe("area guards", () => {
	it("pass over the committed areas and the tagged test files", () => {
		expect([
			...areaParents.check(ctx()),
			...areaRoots.check(ctx()),
			...areaCases.check(ctx()),
		]).toEqual([]);
	});

	it("area-parent names a child whose parent is not registered", () => {
		expect(
			areaParents.check(ctx([area("billing/invoices", ["packages/frontend/src/lib"])])),
		).toEqual(['area "billing/invoices" has no parent area "billing"']);
	});

	it("area-roots names a missing root, a route no area holds and a surface no area holds", () => {
		const problems = areaRoots.check(
			ctx(
				[
					area("schedules", [
						"packages/frontend/src/components/schedules/gone.tsx",
						"packages/api/src/modules/schedules",
					]),
				],
				[],
			),
		);
		expect(problems).toEqual([
			'area "schedules" root packages/frontend/src/components/schedules/gone.tsx does not exist',
			"route packages/frontend/src/routes/_authenticated/schedules/$id.tsx is in no area's roots",
			"route packages/frontend/src/routes/_authenticated/schedules/$id_.runs.$runId.tsx is in no area's roots",
			"route packages/frontend/src/routes/_authenticated/schedules/index.tsx is in no area's roots",
			'surface "schedule.header" (src/components/schedules/schedule.surface.ts) is in no area\'s roots',
			'surface "schedule.row" (src/components/schedules/schedule.surface.ts) is in no area\'s roots',
		]);
	});

	it("area-cases names a test file tagged with no area, and an area no test file covers", () => {
		expect(areaCases.check(ctx([area("billing", ["packages/frontend/src/lib"])], ["schedules"]))).toEqual([
			"packages/frontend/e2e/journeys/schedules.spec.ts tags @area:schedules, which is no area",
			'area "billing" has no test tagged with it or a descendant',
		]);
	});
});
