// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GuardCtx, ManifestEntry } from "@prismalens/wire/registry";
import { describe, expect, it } from "vitest";
import { setting } from "./kinds/setting";

const defaultOption = setting.guards?.find((g) => g.name === "default-option");

const options = [
	{ value: "notify", label: "Notify" },
	{ value: "idle", label: "Install when idle" },
];

function entry(id: string, fields: ManifestEntry["fields"]): ManifestEntry {
	return {
		id,
		file: "src/components/settings/about.settings.ts",
		export: id,
		fields,
	};
}

function ctx(entries: readonly ManifestEntry[]): GuardCtx {
	return {
		kind: "setting",
		manifest: {
			version: 1,
			kinds: {},
			entries: { setting: entries },
			gallery: [],
			uses: {},
		},
		entries,
		live: () => new Map(),
	};
}

const valueEntry = {
	kind: "setting",
	id: "about.autoInstall",
	page: "about",
	label: "Install updates",
	sentence: "Whether an update installs when idle or only notifies you.",
	description: "Notify tells you an update is ready.",
	default: { value: "notify" },
	scope: "server",
	store: { kind: "settings", key: "update.prefs", path: "autoInstall" },
	sensitivity: "read",
	options,
};

const issuesOf = (value: unknown) =>
	(
		setting.schema["~standard"].validate(value) as {
			issues?: readonly { path?: readonly PropertyKey[] }[];
		}
	).issues;

describe("setting's default-option guard", () => {
	it("is declared on the kind", () => {
		expect(defaultOption?.fix).toBe(
			"Set `default.value` to one of the entry's option values.",
		);
	});

	it("reports a default outside its options and passes one inside", () => {
		expect(
			defaultOption?.check(
				ctx([
					entry("about.autoInstall", { default: { value: "never" }, options }),
				]),
			),
		).toEqual([
			'setting "about.autoInstall" defaults to "never", not one of its options',
		]);
		expect(
			defaultOption?.check(
				ctx([
					entry("about.autoInstall", { default: { value: "idle" }, options }),
				]),
			),
		).toEqual([]);
	});

	it("passes a `follows` default and an entry with no options", () => {
		expect(
			defaultOption?.check(
				ctx([
					entry("agent.model", { default: { follows: "the agent's own" }, options }),
					entry("agent.runsAtOnce", { default: { follows: "no limit" } }),
					entry("review.depth", { default: { value: 5 } }),
				]),
			),
		).toEqual([]);
	});
});

describe("setting's schema", () => {
	it("accepts a complete value entry", () => {
		expect(issuesOf(valueEntry)).toBeUndefined();
	});

	it("rejects a value entry missing sensitivity", () => {
		const { sensitivity: _drop, ...without } = valueEntry;
		const issues = issuesOf(without) as readonly {
			code: string;
			errors: readonly (readonly { path: readonly string[] }[])[];
		}[];
		expect(
			issues.map((i) => ({
				code: i.code,
				failedAt: i.errors.map((branch) => branch.map((b) => b.path.join("."))),
			})),
		).toEqual([
			{ code: "invalid_union", failedAt: [["nav"], ["sensitivity"]] },
		]);
	});

	it("accepts a nav entry with none of the value fields", () => {
		expect(
			issuesOf({
				kind: "setting",
				id: "about.page",
				page: "about",
				label: "About",
				sentence: "Version and updates.",
				nav: true,
			}),
		).toBeUndefined();
	});
});
