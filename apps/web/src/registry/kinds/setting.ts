// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PreviewId } from "@prismalens/wire/config/previews";
import { defineKind, guard } from "@prismalens/wire/registry";
import type { SurfaceId } from "@/components/kit/actions";
import type { SettingsTab } from "@/components/settings/settings-sections";
import { defineSetting } from "../defines";
import { drawnOnItsPage, labelled } from "../guards";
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
	/** The preview it belongs to; search leaves it out while that is off, and so must its page. */
	preview?: PreviewId;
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
}

/** A page, list or group search opens, with no value of its own. */
export interface SettingNavSpec extends SettingBase {
	nav: true;
}

/** One setting a person can find, and change unless it is `nav`. */
export type SettingSpec = SettingValueSpec | SettingNavSpec;

export interface SettingOption {
	readonly value: string;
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
	preview: z.optional(text),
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
				z.array(z.object({ value: text, label: text })).check(z.minLength(2)),
			),
		}),
	]),
	refs: { surfaces: "surface" },
	guards: [labelled, drawnOnItsPage, defaultIsAnOption],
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
