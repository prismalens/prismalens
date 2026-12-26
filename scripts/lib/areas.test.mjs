// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The areas a change reaches and the areas a path belongs to, over a graph and over this repo's own. */
import "./test-temp.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";
import { areaTags } from "./area-ids.mjs";
import {
	areaOf,
	areasForPaths,
	dependencyGraph,
	loadAll,
	workspaceSources,
} from "./areas.mjs";

const FE = "packages/frontend/src";
const API = "packages/api/src";
const AREAS = [
	{ id: "core", roots: [`${FE}/components/kit`, `${API}/core`] },
	{
		id: "thread",
		roots: [`${FE}/components/thread`, `${API}/modules/threads`],
	},
	{ id: "thread/panel", roots: [`${FE}/components/thread/panel`] },
	{ id: "settings", roots: [`${FE}/components/settings`] },
];
/** importer → imported, read backwards into who imports each file. */
const graphOf = (/** @type {[string, string][]} */ edges, unresolved = []) => {
	/** @type {Map<string, Set<string>>} */
	const importers = new Map();
	for (const [from, to] of edges) {
		if (!importers.has(to)) importers.set(to, new Set());
		importers.get(to)?.add(from);
	}
	return { importers, unresolved };
};
const GRAPH = graphOf([
	[`${FE}/components/thread/panel/Pane.tsx`, `${FE}/lib/pane-model.ts`],
	[`${FE}/components/settings/Form.tsx`, `${FE}/lib/shared.ts`],
	[`${FE}/components/thread/List.tsx`, `${FE}/lib/shared.ts`],
	[`${FE}/components/kit/Menu.tsx`, `${FE}/lib/menu-keys.ts`],
	[`${FE}/routeTree.gen.ts`, `${FE}/lib/route-only.ts`],
	[`${FE}/registry/registry.gen.ts`, `${FE}/lib/entry-only.ts`],
	[`${FE}/components/kit/Menu.tsx`, `${FE}/registry/registry.gen.ts`],
	[`${API}/modules/threads/threads.service.ts`, `${API}/lib/tree.ts`],
	[`${API}/core/settings/settings.module.ts`, `${API}/lib/tree.ts`],
	[
		`${FE}/components/settings/Form.tsx`,
		"packages/@prismalens/contracts/src/contracts/schedules.ts",
	],
]);
const reach = (/** @type {string[]} */ paths, graph = GRAPH) =>
	areasForPaths(paths, { areas: AREAS, graph }, (p) => p.startsWith("docs/"));

test("a changed file, in a workspace package too, reaches the areas whose roots hold it or a file that imports it", () => {
	assert.deepEqual(
		{
			leaf: reach([`${FE}/components/thread/panel/Pane.tsx`]),
			lib: reach([`${FE}/lib/pane-model.ts`]),
			shared: reach([`${FE}/lib/shared.ts`]),
			workspace: reach([
				"packages/@prismalens/contracts/src/contracts/schedules.ts",
			]),
		},
		{
			leaf: { areas: ["thread", "thread/panel"], specs: [], all: null },
			lib: { areas: ["thread", "thread/panel"], specs: [], all: null },
			shared: { areas: ["settings", "thread"], specs: [], all: null },
			workspace: { areas: ["settings"], specs: [], all: null },
		},
	);
});

test("a Nest module file, the route tree and the generated registry are wiring, not use, so an import through them reaches no area", () => {
	assert.deepEqual(reach([`${API}/lib/tree.ts`]), {
		areas: ["thread"],
		specs: [],
		all: null,
	});
});

test("core, a file no area imports, a path outside the sources, e2e support and an incomplete graph reach every area", () => {
	assert.deepEqual(
		{
			core: reach([`${FE}/lib/menu-keys.ts`]).all,
			orphan: reach([`${FE}/lib/route-only.ts`]).all,
			generated: reach([`${FE}/lib/entry-only.ts`]).all,
			config: reach(["packages/frontend/vite.config.ts"]).all,
			build: reach([
				"packages/@prismalens/contracts/scripts/minify-contract.mjs",
			]).all,
			support: reach(["packages/frontend/e2e/steps/fixtures.ts"]).all,
			incomplete: reach(
				[`${FE}/components/settings/Form.tsx`],
				graphOf([], [`${FE}/a.ts imports ./b`]),
			).all,
		},
		{
			core: `${FE}/lib/menu-keys.ts reaches core`,
			orphan: `${FE}/lib/route-only.ts is in no area and no area imports it`,
			generated: `${FE}/lib/entry-only.ts is in no area and no area imports it`,
			config: "packages/frontend/vite.config.ts is in no area's sources",
			build:
				"packages/@prismalens/contracts/scripts/minify-contract.mjs is in no area's sources",
			support: "packages/frontend/e2e/steps/fixtures.ts is e2e support",
			incomplete: `the import graph is incomplete: ${FE}/a.ts imports ./b does not resolve`,
		},
	);
});

test("tests, docs and ignored paths reach nothing; a changed e2e test file is named as a spec", () => {
	assert.deepEqual(
		reach([
			`${FE}/components/settings/Form.test.tsx`,
			`${API}/modules/threads/threads.service.spec.ts`,
			"packages/api/test/scenarios/limits-replay.int.spec.ts",
			"docs/ci.md",
			"packages/frontend/e2e/journeys/thread-list.spec.ts",
			"packages/frontend/e2e/features/settings.feature",
		]),
		{
			areas: [],
			specs: [
				"packages/frontend/e2e/journeys/thread-list.spec.ts",
				"packages/frontend/e2e/features/settings.feature",
			],
			all: null,
		},
	);
});

test("areaOf answers a source file's owners, a test file's tags and a surface's owners", () => {
	const ctx = {
		areas: AREAS,
		specs: { "packages/frontend/e2e/journeys/panel.spec.ts": ["thread/panel"] },
		surfaces: { "pane.menu": `${FE}/components/thread/panel/pane.surface.ts` },
	};
	assert.deepEqual(
		[
			areaOf(`${FE}/components/thread/panel/Pane.tsx`, ctx),
			areaOf("packages/frontend/e2e/journeys/panel.spec.ts", ctx),
			areaOf("surface:pane.menu", ctx),
			areaOf("surface:missing", ctx),
			areaOf(`${FE}/lib/shared.ts`, ctx),
		],
		[
			["thread", "thread/panel"],
			["thread/panel"],
			["thread", "thread/panel"],
			[],
			[],
		],
	);
});

/** @type {Awaited<ReturnType<typeof loadAll>>} */
let repo;
before(async () => {
	repo = await loadAll(join(import.meta.dirname, "..", ".."));
});

test("on this repo, dependency-cruiser's graph places a leaf, an API service across modules and the kit", () => {
	assert.deepEqual(
		{
			about: areasForPaths(
				["packages/frontend/src/components/settings/AboutSettings.tsx"],
				repo,
			),
			threadTree: areasForPaths(
				["packages/api/src/modules/thread-tree/thread-tree.service.ts"],
				repo,
			),
			kit: areasForPaths(
				["packages/frontend/src/components/kit/Picker.tsx"],
				repo,
			).all,
			unresolved: repo.graph.unresolved,
		},
		{
			about: { areas: ["settings", "settings/about"], specs: [], all: null },
			threadTree: { areas: ["thread"], specs: [], all: null },
			kit: "packages/frontend/src/components/kit/Picker.tsx reaches core",
			unresolved: [],
		},
	);
});

test("the areas read from their sources are the ones the registry's manifest collects", async () => {
	const { readFileSync } = await import("node:fs");
	const { loadAreas } = await import("./areas.mjs");
	const root = join(import.meta.dirname, "..", "..");
	const manifest = JSON.parse(
		readFileSync(
			join(root, "packages/frontend/src/registry/registry.manifest.json"),
			"utf8",
		),
	);
	assert.deepEqual(
		loadAreas(root),
		manifest.entries.area
			.map((/** @type {any} */ e) => ({ id: e.id, roots: e.fields.roots }))
			.sort((/** @type {any} */ a, /** @type {any} */ b) =>
				a.id.localeCompare(b.id),
			),
	);
});

test("a workspace import resolves to the source its export is built from, and a generated export to the package entry", () => {
	const { alias } = workspaceSources(join(import.meta.dirname, "..", ".."));
	const at = (/** @type {string} */ name) =>
		alias[name]?.replaceAll("\\", "/").replace(/^.*\/packages\//, "packages/");
	assert.deepEqual(
		{
			entry: at("@prismalens/contracts$"),
			generated: at("@prismalens/contracts/contract.min.json$"),
		},
		{
			entry: "packages/@prismalens/contracts/src/index.ts",
			generated: "packages/@prismalens/contracts/src/index.ts",
		},
	);
});

test("the graph leaves out an unresolved import of a generated module, and keeps any other", async () => {
	const root = mkdtempSync(join(tmpdir(), "pl-areas-"));
	const write = (/** @type {string} */ f, /** @type {string} */ text) => {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), text);
	};
	write(
		`${FE}/a.ts`,
		'import "./registry.gen";\nimport "@/registry/registry.gen";\nimport "./gone";\n',
	);
	write(`${API}/b.ts`, "export {};\n");
	mkdirSync(join(root, "packages/@prismalens"), { recursive: true });
	try {
		assert.deepEqual((await dependencyGraph(root)).unresolved, [
			`${FE}/a.ts imports ./gone`,
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("an area tag is read whole, so a malformed one stays malformed for the unknown-area guard", () => {
	assert.deepEqual(
		areaTags(
			"// Areas (#1419): @area:thread/Unknown @area:thread_typo\n@pr2 @area:thread/panel/pr\nFeature: x",
		),
		["thread/Unknown", "thread/panel/pr", "thread_typo"],
	);
});
