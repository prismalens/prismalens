// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineKind } from "@prismalens/wire/registry";
import { defineBehaviour } from "../defines";
import { contracted, labelled, linted, owned, statedIfDrawn } from "../guards";
import { states, text, z } from "./schema";

export type BehaviourClass =
	"action" | "input" | "async" | "composite" | "intent" | "layer";

/** One owner per UI behaviour class (#1335): where the behaviour lives in code and the rows its tests hold. */
export interface BehaviourSpec {
	id: string;
	class: BehaviourClass;
	label: string;
	/** The module and export that own the behaviour; a component's root carries `data-behaviour="<id>"`. */
	owner: { module: string; export: string };
	/** The standards its rows restate: an APG page, a GUIDELINES anchor. */
	standard: readonly string[];
	/** Each row has a test whose title, or a story with a `play` whose name, carries `@behaviour:<id>#<row>`. */
	rows: readonly string[];
	/** The syntactic lint that catches the spelling that recurred, e.g. "L10". */
	lint?: string;
	/** Gallery ids that draw it; a composite needs `default` and `phone`, or stories beside its owner. */
	states?: { readonly default: string; readonly phone: string } & Readonly<
		Record<string, string>
	>;
	keywords: readonly string[];
}

export interface BehaviourDef extends BehaviourSpec {
	readonly kind: "behaviour";
}

const row = z
	.string()
	.check(
		z.regex(/^[a-z0-9][a-z0-9-]*$/, "must be lower-case words joined by -"),
	);

export const behaviour = defineKind({
	name: "behaviour",
	suffix: ".behaviour.ts",
	about:
		"The one owner of a UI behaviour class (actions, a composite's keys and focus, reads, drafts): its module, standard, rows and lint. Use the owner; never rebuild the behaviour by hand.",
	schema: z.object({
		kind: z.literal("behaviour"),
		// The test-tag grammar (`@behaviour:<id>#<row>`): an id its readers can't parse is never covered.
		id: row,
		class: z.enum(["action", "input", "async", "composite", "intent", "layer"]),
		label: text,
		owner: z.object({ module: text, export: text }),
		standard: z.array(text),
		rows: z.array(row).check(z.minLength(1)),
		lint: z.optional(z.string().check(z.regex(/^L\d+$/, "must read L<n>"))),
		states: z.optional(states),
		keywords: z.array(text).check(z.minLength(1)),
	}),
	refs: {},
	guards: [labelled, owned, statedIfDrawn, contracted, linted],
	runtime: false,
	define: defineBehaviour,
	keywords: [
		"behaviour",
		"behavior",
		"owner",
		"keyboard",
		"focus",
		"arrow",
		"dropdown",
		"menu",
		"tabs",
		"tablist",
		"listbox",
		"picker",
		"combobox",
		"composite",
		"pending",
		"double",
		"twice",
		"submit",
		"write",
		"mutate",
		"confirm",
		"dialog",
		"undo",
	],
	uses: { attribute: "data-behaviour" },
	scaffold: {
		dir: "src/components/kit",
		imports: ['import { define } from "@/registry/define";'],
		entry: `export const {{name}} = define.behaviour({
	id: "{{id}}",
	class: "composite",
	label: "{{label}}",
	owner: { module: "src/components/kit/<File>.tsx", export: "<Export>" },
	standard: [],
	rows: [],
	keywords: [],
});`,
	},
});
