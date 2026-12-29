// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { GuardCtx, Manifest, ManifestEntry } from "@prismalens/wire/registry";
import { describe, expect, it } from "vitest";
import { contracted, linted, owned, statedIfDrawn } from "./guards";
import { behaviour } from "./kinds/behaviour";

function entry(
	id: string,
	fields: ManifestEntry["fields"],
	file = "src/components/kit/menu.behaviour.ts",
): ManifestEntry {
	return { id, file, export: id, fields };
}

function ctx(
	entries: readonly ManifestEntry[],
	manifest: Partial<Manifest> = {},
): GuardCtx {
	const full: Manifest = {
		version: 1,
		kinds: {},
		entries: { behaviour: entries },
		gallery: [],
		uses: {},
		...manifest,
	};
	return {
		kind: "behaviour",
		manifest: full,
		entries,
		live: () => new Map(),
	};
}

describe("behaviour guards", () => {
	it("owned fails when the module is missing, the export is missing, or a component root has no data-behaviour", () => {
		expect(
			owned.check(
				ctx([
					entry("menu", {
						owner: { module: "src/missing-owner.tsx", export: "Menu" },
					}),
				]),
			),
		).toEqual([
			'behaviour "menu" owner module src/missing-owner.tsx does not exist',
		]);
		expect(
			owned.check(
				ctx([
					entry("menu", {
						owner: {
							module: "src/components/kit/admission.ts",
							export: "Missing",
						},
					}),
				]),
			),
		).toEqual([
			'behaviour "menu" owner src/components/kit/admission.ts does not export Missing',
		]);
		expect(
			owned.check(
				ctx([
					entry("probe", {
						owner: {
							module: "src/components/kit/ActionButton.tsx",
							export: "ActionButton",
						},
					}),
				]),
			),
		).toEqual([
			'behaviour "probe" owner ActionButton is a component whose root has no data-behaviour="probe"',
		]);
		expect(
			owned.check(
				ctx([
					entry("menu", {
						owner: {
							module: "src/components/kit/MenuImpl.tsx",
							export: "Menu",
						},
					}),
				]),
			),
		).toEqual([]);
	});

	it("owned passes a component owner whose marker the manifest's uses records for its module, as for data-behaviour in expression form", () => {
		// PickerList holds no literal data-behaviour="probe", so only the recorded use can pass it.
		expect(
			owned.check(
				ctx(
					[
						entry("probe", {
							owner: {
								module: "src/components/kit/PickerList.tsx",
								export: "PickerList",
							},
						}),
					],
					{
						uses: {
							behaviour: [
								{ id: "probe", file: "src/components/kit/PickerList.tsx" },
							],
						},
					},
				),
			),
		).toEqual([]);
	});

	it.each([
		["picker.rail", false],
		["filePicker", false],
		["picker-rail", true],
	])(
		"the behaviour schema reads the id %s as valid: %s, as the tag readers do",
		(id, valid) => {
			const parsed = behaviour.schema["~standard"].validate({
				kind: "behaviour",
				id,
				class: "action",
				label: "Picker rail",
				owner: {
					module: "src/components/kit/TileRail.tsx",
					export: "TileRail",
				},
				standard: [],
				rows: ["show"],
				keywords: ["picker"],
			}) as { issues?: readonly { path?: readonly PropertyKey[] }[] };
			const fields = (parsed.issues ?? []).map((i) => i.path?.join("."));
			expect(fields).toEqual(valid ? [] : ["id"]);
		},
	);

	it("stated requires a composite's default and phone states to be ids the gallery draws", () => {
		expect(
			statedIfDrawn.check(ctx([entry("menu", { class: "composite" })])),
		).toEqual(['behaviour "menu" is a composite with no states']);
		expect(
			statedIfDrawn.check(ctx([entry("action", { class: "action" })])),
		).toEqual([]);
		expect(
			statedIfDrawn.check(
				ctx(
					[
						entry("menu", {
							class: "composite",
							states: { default: "menu-open" },
						}),
					],
					{ gallery: ["menu-open"] },
				),
			),
		).toEqual(['behaviour "menu" has no phone state']);
		expect(
			statedIfDrawn.check(
				ctx(
					[
						entry("menu", {
							class: "composite",
							states: { default: "missing", phone: "menu-open" },
						}),
					],
					{ gallery: ["menu-open"] },
				),
			),
		).toEqual([
			'behaviour "menu" state default names "missing", which the gallery does not draw',
		]);
		expect(
			statedIfDrawn.check(
				ctx(
					[
						entry("menu", {
							class: "composite",
							states: { default: "menu-open", phone: "menu-open" },
						}),
					],
					{ gallery: ["menu-open"] },
				),
			),
		).toEqual([]);
	});

	it("contracted fails a row with no tagged test and a tag that names a row the entry lacks", () => {
		const bare = entry("menu", { rows: ["enter-opens"] });
		expect(contracted.check(ctx([bare]))).toEqual([
			'behaviour "menu" row enter-opens has no test titled @behaviour:menu#enter-opens',
		]);
		expect(
			contracted.check(
				ctx([bare], {
					cases: [
						{
							file: "e2e/journeys/kit-behaviour.spec.ts",
							conditions: [],
							walks: [],
							surfaces: [],
							behaviours: ["menu#enter-opens", "menu#no-such-row"],
						},
					],
				}),
			),
		).toEqual([
			"e2e/journeys/kit-behaviour.spec.ts tags @behaviour:menu#no-such-row, which no behaviour registers",
		]);
		expect(
			contracted.check(
				ctx([bare], {
					cases: [
						{
							file: "e2e/journeys/kit-behaviour.spec.ts",
							conditions: [],
							walks: [],
							surfaces: [],
							behaviours: ["menu#enter-opens"],
						},
					],
				}),
			),
		).toEqual([]);
	});

	it("linted accepts L12 because biome.json loads its plugin and rejects a rule with no plugin", () => {
		expect(linted.check(ctx([entry("action", { lint: "L12" })]))).toEqual([]);
		expect(linted.check(ctx([entry("action", { lint: "L99" })]))).toEqual([
			'behaviour "action" names L99, which has no plugin',
		]);
		expect(linted.check(ctx([entry("menu", {})]))).toEqual([]);
	});
});
