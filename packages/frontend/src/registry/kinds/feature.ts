// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineKind } from "@prismalens/registry";
import type { FeaturePlaceId } from "../closed/feature-place";
import { defineFeature } from "../defines";
import { labelled } from "../guards";
import { plainId, text, z } from "./schema";

/**
 * Something a person would name, across the places it shows up. Where it goes is computed from the
 * entries that name it in `feature`; this holds only what they cannot say.
 */
export interface FeatureSpec {
	id: string;
	label: string;
	/** Why a place has nothing. `pnpm registry gen` fails on a place with neither an entry nor a reason. */
	none?: Partial<Record<FeaturePlaceId, string>>;
	/** What happens when the thing is removed. */
	removal: string;
}

export type FeatureDef = FeatureSpec & { readonly kind: "feature" };

export const feature = defineKind({
	name: "feature",
	suffix: ".features.ts",
	about:
		"A feature across the app: why a place has nothing for it, and what removing it does. Settings, actions, surfaces, notifications and pl commands name it in their `feature` field.",
	keywords: ["feature", "capability", "map", "reach", "everywhere", "removal"],
	schema: z.object({
		kind: z.literal("feature"),
		id: plainId,
		label: text,
		none: z.optional(
			z.partial(
				z.object({
					settings: text,
					actions: text,
					surfaces: text,
					notifications: text,
					cli: text,
				}),
			),
		),
		removal: text,
	}),
	refs: {},
	guards: [labelled],
	runtime: false,
	define: defineFeature,
	scaffold: {
		dir: "src/registry/features",
		// Data the workspace check covers (registry/src/gen/features.ts), not a unit test.
		test: false,
		imports: ['import { define } from "@/registry/define";'],
		entry: `export const {{name}} = define.feature({
	id: "{{id}}",
	label: "{{label}}",
	none: {},
	removal: "",
});`,
	},
});
