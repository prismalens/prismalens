// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineKind } from "@prismalens/wire/registry";
import { defineArea } from "../defines";
import {
	areaCases,
	areaParents,
	areaRoots,
	FACT_GUARDS,
	labelled,
} from "../guards";
import { facts, type ScreenFacts, text, z } from "./schema";

/**
 * A part of the app a change can reach and a test can cover (#1419). A changed file reaches every area
 * whose roots import it (scripts/lib/areas.mjs); a test file names its areas with `@area:<id>` tags.
 */
export interface AreaSpec extends ScreenFacts {
	/** A path, `thread/panel/pr`: its parent is the id without its last segment. `core` is what every page loads. */
	id: string;
	label: string;
	/** Repo-relative files or folders the area starts at: UI routes and components, Nest modules. */
	roots: readonly string[];
}

export type AreaDef = AreaSpec & { readonly kind: "area" };

export const area = defineKind({
	name: "area",
	suffix: ".areas.ts",
	about:
		"A part of the app, by path id (thread/panel/pr): its UI and API roots, and the @area:<id> tags of the tests that cover it. CI runs the tests of the areas a change reaches.",
	keywords: [
		"area",
		"part",
		"section",
		"feature",
		"ownership",
		"owner",
		"test",
		"tag",
		"shard",
		"ci",
	],
	schema: z.object({
		kind: z.literal("area"),
		id: z
			.string()
			.check(
				z.regex(
					/^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/,
					"must be lower-case words joined by /",
				),
			),
		label: text,
		roots: z.array(text).check(z.minLength(1)),
		...facts,
	}),
	refs: {
		"words.status": "statusKind",
		"words.marks": "mark",
		"words.conditions": "condition",
	},
	guards: [labelled, areaParents, areaRoots, areaCases, ...FACT_GUARDS],
	runtime: false,
	define: defineArea,
	scaffold: {
		dir: "src/registry/areas",
		ids: "path",
		// Data a guard covers (areaRoots, areaCases), not a unit test.
		test: false,
		imports: ['import { define } from "@/registry/define";'],
		entry:
			'export const {{name}} = define.area({\n\tid: "{{id}}",\n\tlabel: "{{label}}",\n\troots: [],\n});',
	},
});
