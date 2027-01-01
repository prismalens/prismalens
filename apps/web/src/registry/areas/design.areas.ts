// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const design = define.area({
	id: "design",
	label: "The design gallery the kit's behaviour tests run on",
	roots: ["apps/web/src/routes/[_]design.tsx", "apps/web/src/design"],
	data: [],
	words: {
		status: [
			"approval",
			"question",
			"limited",
			"blocked",
			"failed",
			"interrupted",
			"working",
			"waiting",
			"stopped",
			"done",
			"settled",
			"idle",
		],
	},
	why: {
		line: "Shared components stand in each state from fixtures, with no API behind them, so their look and behaviour are tested without a run.",
		issue: 1101,
	},
	tests: [
		"src/design/pseudo-loc.test.ts",
		"e2e/journeys/design-matrix.spec.ts",
		"e2e/journeys/gallery-states.spec.ts",
		"e2e/journeys/gallery-open.spec.ts",
		"e2e/journeys/text-fit.spec.ts",
	],
});
