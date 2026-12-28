// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { z } from "zod";
import { defineKind, guard } from "../../registry/index.ts";
import { definePreview, type PreviewDef } from "../preview.ts";

const text = z.string().trim().min(1);
const TRACKS = /^#[1-9]\d*$/;

/** A preview with no way out stays for ever: each says what must be true to leave. */
const leaves = guard(
	"leaves",
	'Set leaves: { when: "what must be true for it to leave the Previews page" }, and tracks: "#1234" only for a public issue.',
	(c) =>
		(Array.from(c.live("preview").values()) as Partial<PreviewDef>[]).flatMap(
			(p) => [
				...(p.leaves?.tracks === undefined || TRACKS.test(p.leaves.tracks)
					? []
					: [`preview "${p.id}" tracks something that is not a public issue`]),
				...(p.leaves?.when?.trim()
					? []
					: [`preview "${p.id}" does not say what must be true to leave`]),
			],
		),
);

/** The page shows these words as they are. */
const written = guard(
	"written",
	"Write what a person gets, and what turning it off does to its data and to running work.",
	(c) =>
		(Array.from(c.live("preview").values()) as Partial<PreviewDef>[])
			.filter((p) =>
				[p.label, p.sentence, p.turnedOff?.says].some((w) =>
					/\bTODO\b/.test(w ?? ""),
				),
			)
			.map((p) => `preview "${p.id}" still has the template's words`),
);

export const preview = defineKind({
	name: "preview",
	suffix: ".preview.ts",
	about:
		"An add-on that ships switched off until it is finished: its words on Settings, Previews, what turning it off does, and what must be true for it to leave.",
	keywords: ["preview", "unfinished", "experiment", "beta", "feature flag"],
	schema: z.object({
		kind: z.literal("preview"),
		id: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
		label: text,
		sentence: text,
		turnedOff: z
			.object({ says: text, stopsWork: z.boolean().optional() })
			.strict(),
		// The guard names a missing way out in words; the schema only knows its shape.
		leaves: z.unknown(),
	}),
	refs: {},
	guards: [leaves, written],
	mayBeEmpty: "Every preview leaves once it is finished or dropped.",
	define: definePreview,
	scaffold: {
		dir: "src/providers/previews",
		file: "src/providers/previews/{{id}}.preview.ts",
		imports: ['import { definePreview } from "../preview.ts";'],
		entry: `export const {{name}} = definePreview({
	id: "{{id}}",
	label: "{{label}}",
	sentence: "TODO: what a person gets, in one sentence.",
	turnedOff: { says: "TODO: what happens to its data and to running work." },
	leaves: { when: "" },
});`,
		test: false,
	},
});
