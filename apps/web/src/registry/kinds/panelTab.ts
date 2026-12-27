// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	defineKind,
	fieldAt,
	guard,
	stringsIn,
} from "@prismalens/wire/registry";
import type { LucideIcon } from "lucide-react";
import type { PanelPlace } from "@/components/thread/panel/panel-places";
import { definePanelTab } from "../defines";
import { galleryStates, labelled } from "../guards";
import type { ActionId } from "../registry.gen";
import { fn, icon, plainId, states, text, z } from "./schema";

/** What a thread must have before a tab can open in it. */
export const PANEL_TAB_NEEDS = ["worktree", "folder", "terminal"] as const;
export type PanelTabNeed = (typeof PANEL_TAB_NEEDS)[number];

/** One thing the right panel can hold: something outside the conversation, or an agent at work. */
export interface PanelTabSpec extends PanelPlace {
	id: string;
	label: string;
	icon: LucideIcon;
	/** Set when `+` lists it: the action whose key opens it. */
	offer?: { action: ActionId; needs?: PanelTabNeed };
	/** Opened from a list or a link, it gives way to the next one until the person keeps it. */
	temporary?: true;
	/** Gallery ids that draw it. */
	states: { default: string; phone: string } & Readonly<Record<string, string>>;
	/** The names links and saved layouts hold for it, its own id first. */
	stored: readonly { column: "panel"; value: string }[];
}

export type PanelTabDef = PanelTabSpec & { readonly kind: "panelTab" };

/** An offered tab's action is a row of the panel's own `+` menu. */
export const offered = guard(
	"offered",
	"Place the offer's action in the pane.open surface (pane-menu.surface.ts).",
	(c) => {
		const plus = c.manifest.entries.surface?.find((s) => s.id === "pane.open");
		const rows = new Set(
			plus ? stringsIn(fieldAt(plus.fields, "menus.more")) : [],
		);
		return c.entries.flatMap((e) => {
			const action = fieldAt(e.fields, "offer.action");
			return typeof action === "string" && !rows.has(action)
				? [`panelTab "${e.id}" offers ${action}, which + does not list`]
				: [];
		});
	},
);

/** Links and saved layouts hold a tab's id, so it claims that id in the ledger, which keeps it for good. */
export const claimsItsId = guard(
	"claimed",
	'Write stored: [{ column: "panel", value: "<its id>" }], old ids after it.',
	(c) =>
		c.entries
			.filter((e) => {
				const first = Array.isArray(e.fields.stored)
					? (e.fields.stored[0] as { value?: unknown } | undefined)
					: undefined;
				return first?.value !== e.id;
			})
			.map((e) => `panelTab "${e.id}" does not claim its own id`),
);

export const panelTab = defineKind({
	name: "panelTab",
	suffix: ".panelTabs.ts",
	about:
		"A tab the thread's right panel can open: its name, icon, what it needs and the action that opens it. The + menu, the empty panel, links and saved layouts read it.",
	keywords: [
		"tab",
		"panel",
		"pane",
		"right panel",
		"browser",
		"terminal",
		"files",
		"changes",
		"viewer",
		"open",
	],
	schema: z.object({
		kind: z.literal("panelTab"),
		id: plainId,
		label: text,
		icon,
		pane: text,
		place: z.optional(z.record(z.string(), z.unknown())),
		placeOf: z.optional(fn),
		offer: z.optional(
			z.object({
				action: text,
				needs: z.optional(z.enum(PANEL_TAB_NEEDS)),
			}),
		),
		temporary: z.optional(z.literal(true)),
		states,
		stored: z
			.array(z.object({ column: z.literal("panel"), value: text }))
			.check(z.minLength(1)),
	}),
	refs: { "offer.action": "action" },
	guards: [labelled, galleryStates, offered, claimsItsId],
	define: definePanelTab,
	scaffold: {
		ids: "plain",
		next: [
			"Say which pane draws it: a line in PANEL_PLACES (src/components/thread/panel/panel-places.ts).",
		],
		dir: "src/components/thread/panel",
		imports: [
			'import { FileText } from "lucide-react";',
			'import { define } from "@/registry/define";',
			'import { PANEL_PLACES } from "./panel-places";',
		],
		entry: `export const {{name}} = define.panelTab({
	id: "{{id}}",
	label: "{{label}}",
	icon: FileText,
	...PANEL_PLACES["{{id}}"],
	states: { default: "{{slug}}", phone: "{{slug}}" },
	stored: [{ column: "panel", value: "{{id}}" }],
});`,
	},
});
