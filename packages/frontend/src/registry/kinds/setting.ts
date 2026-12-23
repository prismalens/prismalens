// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineKind, guard } from "@prismalens/registry";
import type { SurfaceId } from "@/components/kit/actions";
import {
	SETTINGS_SECTIONS,
	type SettingsTab,
} from "@/components/settings/settings-sections";
import { defineSetting } from "../defines";
import { labelled } from "../guards";
import { dottedId, text, z } from "./schema";

/** Fields every setting entry has, value or not. */
interface SettingBase {
	/** `page.name`, e.g. `models.newThread`. */
	id: string;
	page: SettingsTab;
	/** The row's or group's test id, which is also its anchor; absent opens the page's top. */
	anchor?: string;
	/** The row's name, as search lists it. */
	label: string;
	/** One plain sentence on what it does: the row's line and search's. */
	sentence: string;
	/** Other words a person might type for it. */
	also?: string;
	/** The surfaces whose look or behaviour it changes. */
	surfaces?: readonly SurfaceId[];
	/** The heading it sits under: one of its page's `groups`. */
	group: string;
	/** Its place in the group, lowest first; ties go by registry order. */
	order?: number;
	/** Drawn only in the desktop app. */
	desktop?: true;
}

/**
 * Where one value is kept, for an agent or the server to find it by entry. Who reads it:
 * `person` follows the person across devices; `agent` is kept per kind of agent.
 */
export type SettingScope =
	"person" | "device" | "server" | "agent" | "project" | "instance" | "thread";
/** `settings`: a server settings row named `key`; `path` is the dotted path inside its JSON (a map key keeps its own dots). */
export type SettingStoreKind =
	"settings" | "column" | "cookie" | "browser" | "file" | "os";
export interface SettingStore {
	readonly kind: SettingStoreKind;
	readonly key: string;
	readonly path?: string;
}
/** `read`: safe to show an agent. `private`: a path, URL, command or text; ask first. `credential`: say only set or unset. */
export type SettingSensitivity = "read" | "private" | "credential";
/** A fixed value, or what it follows when unset (`follows`: one phrase, e.g. "the agent's own"). */
export type SettingDefault =
	| { readonly value: string | number | boolean | null }
	| { readonly follows: string };

/**
 * What draws a value. Absent, a switch draws a true or false default and a list draws `options`.
 * `own`: a component in `form/own-controls`. `agents`: kept per agent, set on each agent's page.
 * `panel`: the panel named by `in` draws it. `gesture`: set where `where` says, never on the page.
 */
export type SettingControl =
	| {
			readonly kind: "number";
			readonly min: number;
			readonly max: number;
			/** Said after the number, e.g. "days". */
			readonly unit?: string;
	  }
	| {
			readonly kind: "text";
			readonly placeholder: string;
			readonly mono?: true;
			readonly max?: number;
	  }
	/** `wide`: it needs the row's full width, under the name. */
	| { readonly kind: "own"; readonly wide?: true }
	| { readonly kind: "agents" }
	| { readonly kind: "panel"; readonly in: string }
	| { readonly kind: "gesture"; readonly where: string };

/** One value a person can change: what it does, its default, where it is kept and who may see it. */
export interface SettingValueSpec extends SettingBase {
	/** What changes, for whom, its unit and range, and its cost or risk: enough to advise from. */
	description: string;
	default: SettingDefault;
	scope: SettingScope;
	store: SettingStore;
	sensitivity: SettingSensitivity;
	/** The environment variable that wins over it, when one does. */
	env?: string;
	/** A choice's stored values and their words; its control lists these. */
	options?: readonly SettingOption[];
	control?: SettingControl;
	/** What may set its own value over this one. */
	overriddenBy?: "project" | "thread";
	/** The setting that must be on for this one to do anything. */
	needs?: string;
	/** Changed only from the computer running PrismaLens. */
	hostOnly?: true;
	/** What can go wrong with it on; always in view. */
	risk?: string;
}

/** A page, list or group search opens, with no value of its own. */
export interface SettingNavSpec extends SettingBase {
	nav: true;
}

/** One setting a person can find, and change unless it is `nav`. */
export type SettingSpec = SettingValueSpec | SettingNavSpec;

export interface SettingOption {
	readonly value: string | number;
	readonly label: string;
}

export type SettingDef = SettingSpec & { readonly kind: "setting" };

const base = {
	kind: z.literal("setting"),
	id: dottedId,
	page: text,
	anchor: z.optional(text),
	label: text,
	sentence: text,
	also: z.optional(text),
	surfaces: z.optional(z.array(z.string())),
	group: text,
	order: z.optional(z.number()),
	desktop: z.optional(z.literal(true)),
};

/** A choice's default is one of its options. */
const defaultIsAnOption = guard(
	"default-option",
	"Set `default.value` to one of the entry's option values.",
	(c) =>
		c.entries.flatMap((e) => {
			const opts = e.fields.options;
			const d = e.fields.default;
			if (!Array.isArray(opts) || typeof d !== "object" || d === null)
				return [];
			if (!("value" in d)) return [];
			const values = opts.map((o) =>
				typeof o === "object" && o !== null && "value" in o ? o.value : null,
			);
			return values.includes(d.value)
				? []
				: [
						`setting "${e.id}" defaults to ${JSON.stringify(d.value)}, not one of its options`,
					];
		}),
);

const literal = (v: unknown): v is Readonly<Record<string, unknown>> =>
	typeof v === "object" && v !== null;

/** Every value has something that draws it, and names only settings that exist. */
const controlled = guard(
	"controlled",
	"Give it a true or false default, `options`, or a `control`; `needs` and `control.in` name another setting's id.",
	(c) => {
		const ids = new Set(c.entries.map((e) => e.id));
		return c.entries.flatMap((e) => {
			const { nav, control, options, needs } = e.fields;
			if (nav) return [];
			const d = e.fields.default;
			const on = literal(d) && typeof d.value === "boolean";
			const out: string[] = [];
			if (!on && !options && !literal(control))
				out.push(`setting "${e.id}" has nothing that draws it`);
			const names = [needs, literal(control) ? control.in : undefined];
			for (const id of names)
				if (typeof id === "string" && !ids.has(id))
					out.push(`setting "${e.id}" names "${id}", which is not a setting`);
			return out;
		});
	},
);

/** Its group is one its page lists, so no row falls off the page. */
const grouped = guard(
	"grouped",
	"Use one of the page's `groups` in components/settings/settings-sections.ts, or add one there.",
	(c) =>
		c.entries.flatMap((e) => {
			const page = SETTINGS_SECTIONS.find((s) => s.tab === e.fields.page);
			return page?.groups.includes(String(e.fields.group))
				? []
				: [
						`setting "${e.id}" is in group "${String(e.fields.group)}", which page "${String(e.fields.page)}" does not list`,
					];
		}),
);

export const setting = defineKind({
	name: "setting",
	suffix: ".settings.ts",
	about:
		"A setting: its page and anchor, its words for search, and for a value its description, default, scope, store and sensitivity.",
	schema: z.union([
		z.object({ ...base, nav: z.literal(true) }),
		z.object({
			...base,
			description: text,
			default: z.union([
				z.object({
					value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
				}),
				z.object({ follows: text }),
			]),
			scope: z.enum([
				"person",
				"device",
				"server",
				"agent",
				"project",
				"instance",
				"thread",
			]),
			store: z.object({
				kind: z.enum(["settings", "column", "cookie", "browser", "file", "os"]),
				key: text,
				path: z.optional(text),
			}),
			sensitivity: z.enum(["read", "private", "credential"]),
			env: z.optional(text),
			options: z.optional(
				z
					.array(z.object({ value: z.union([text, z.number()]), label: text }))
					.check(z.minLength(2)),
			),
			control: z.optional(
				z.union([
					z.object({
						kind: z.literal("number"),
						min: z.number(),
						max: z.number(),
						unit: z.optional(text),
					}),
					z.object({
						kind: z.literal("text"),
						placeholder: text,
						mono: z.optional(z.literal(true)),
						max: z.optional(z.number()),
					}),
					z.object({
						kind: z.literal("own"),
						wide: z.optional(z.literal(true)),
					}),
					z.object({ kind: z.literal("agents") }),
					z.object({ kind: z.literal("panel"), in: dottedId }),
					z.object({ kind: z.literal("gesture"), where: text }),
				]),
			),
			overriddenBy: z.optional(z.enum(["project", "thread"])),
			needs: z.optional(dottedId),
			hostOnly: z.optional(z.literal(true)),
			risk: z.optional(text),
		}),
	]),
	refs: { surfaces: "surface" },
	guards: [labelled, defaultIsAnOption, controlled, grouped],
	uses: { calls: ["settingOf"] },
	define: defineSetting,
	keywords: [
		"setting",
		"preference",
		"option",
		"toggle",
		"configure",
		"default",
		"choice",
		"set",
	],
	scaffold: {
		dir: "src/components/settings",
		imports: ['import { define } from "@/registry/define";'],
		entry: `export const {{name}} = define.setting({
	id: "{{id}}",
	page: "{{object}}",
	group: "TODO",
	label: "{{label}}",
	sentence: "{{label}}: one plain sentence on what it does.",
	description: "What changes, for whom, its unit and range, and its cost or risk.",
	default: { value: false },
	scope: "server",
	store: { kind: "settings", key: "TODO" },
	sensitivity: "read",
});`,
	},
});
