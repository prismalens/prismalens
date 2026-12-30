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
	harnessSources,
	loadAll,
	workspaceSources,
} from "./areas.mjs";

const FE = "apps/web/src";
const API = "apps/runtime/src";
const AREAS = [
	{
		id: "core",
		roots: [`${FE}/components/kit`, `${API}/core`, `${API}/bootstrap/wiring`],
	},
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
	[`${API}/bootstrap/wiring/host.ts`, `${API}/lib/tree.ts`],
	[
		`${FE}/components/settings/Form.tsx`,
		"packages/wire/src/contracts/schedules.ts",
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
			workspace: reach(["packages/wire/src/contracts/schedules.ts"]),
		},
		{
			leaf: { areas: ["thread", "thread/panel"], specs: [], all: null },
			lib: { areas: ["thread", "thread/panel"], specs: [], all: null },
			shared: { areas: ["settings", "thread"], specs: [], all: null },
			workspace: { areas: ["settings"], specs: [], all: null },
		},
	);
});

test("the API's build files, the route tree and the generated registry are wiring, not use, so an import through them reaches no area", () => {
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
			config: reach(["apps/web/vite.config.ts"]).all,
			build: reach(["packages/wire/scripts/minify-contract.mjs"]).all,
			support: reach(["apps/web/e2e/steps/fixtures.ts"]).all,
			incomplete: reach(
				[`${FE}/components/settings/Form.tsx`],
				graphOf([], [`${FE}/a.ts imports ./b`]),
			).all,
		},
		{
			core: `${FE}/lib/menu-keys.ts reaches core`,
			orphan: `${FE}/lib/route-only.ts is in no area and no area imports it`,
			generated: `${FE}/lib/entry-only.ts is in no area and no area imports it`,
			config: "apps/web/vite.config.ts is in no area's sources",
			build:
				"packages/wire/scripts/minify-contract.mjs is in no area's sources",
			support: "apps/web/e2e/steps/fixtures.ts is e2e support",
			incomplete: `the import graph is incomplete: ${FE}/a.ts imports ./b does not resolve`,
		},
	);
});

test("tests, docs and ignored paths reach nothing; a changed e2e test file is named as a spec", () => {
	assert.deepEqual(
		reach([
			`${FE}/components/settings/Form.test.tsx`,
			`${API}/modules/threads/threads.service.spec.ts`,
			"apps/runtime/test/scenarios/limits-replay.int.spec.ts",
			"docs/ci.md",
			"apps/web/e2e/journeys/thread-list.spec.ts",
			"apps/web/e2e/features/settings.feature",
		]),
		{
			areas: [],
			specs: [
				"apps/web/e2e/journeys/thread-list.spec.ts",
				"apps/web/e2e/features/settings.feature",
			],
			all: null,
		},
	);
});

test("areaOf answers a source file's owners, a test file's tags and a surface's owners", () => {
	const ctx = {
		areas: AREAS,
		specs: { "apps/web/e2e/journeys/panel.spec.ts": ["thread/panel"] },
		surfaces: { "pane.menu": `${FE}/components/thread/panel/pane.surface.ts` },
	};
	assert.deepEqual(
		[
			areaOf(`${FE}/components/thread/panel/Pane.tsx`, ctx),
			areaOf("apps/web/e2e/journeys/panel.spec.ts", ctx),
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
				["apps/web/src/components/settings/AboutSettings.tsx"],
				repo,
			),
			threadTree: areasForPaths(
				["apps/runtime/src/threads/tree/thread-tree.service.ts"],
				repo,
			),
			kit: areasForPaths(["apps/web/src/components/kit/Picker.tsx"], repo).all,
			unresolved: repo.graph.unresolved,
		},
		{
			about: { areas: ["settings", "settings/about"], specs: [], all: null },
			threadTree: { areas: ["thread"], specs: [], all: null },
			kit: "apps/web/src/components/kit/Picker.tsx reaches core",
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
			join(root, "apps/web/src/registry/registry.manifest.json"),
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
			entry: at("@prismalens/wire$"),
			generated: at("@prismalens/wire/contract.min.json$"),
		},
		{
			entry: "packages/wire/src/index.ts",
			generated: "packages/wire/src/index.ts",
		},
	);
});

/** A repo of these files, under temp; `use` gets its root. */
const withRepo = async (
	/** @type {Record<string, string>} */ files,
	/** @type {(root: string) => unknown} */ use,
) => {
	const root = mkdtempSync(join(tmpdir(), "pl-areas-"));
	mkdirSync(join(root, "packages/@prismalens"), { recursive: true });
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), text);
	}
	try {
		await use(root);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
};

test("on a checkout nothing was generated in, the graph leaves out imports of a generated module and the Prisma client, and keeps any other", () =>
	withRepo(
		{
			[`${FE}/a.ts`]:
				'import "./registry.gen";\nimport "@/registry/registry.gen";\nimport "./gone";\nimport "./generated/client.js";\n',
			[`${API}/store/index.ts`]:
				'export * from "./generated/client.js";\nexport * from "./generated-by-hand/client.js";\n',
			[`${API}/store/prisma/service.ts`]:
				'import type { A } from "../generated/client.js";\nexport type B = A;\n',
		},
		async (root) =>
			assert.deepEqual((await dependencyGraph(root)).unresolved.sort(), [
				`${API}/store/index.ts imports ./generated-by-hand/client.js`,
				`${FE}/a.ts imports ./generated/client.js`,
				`${FE}/a.ts imports ./gone`,
			]),
	));

test("the product sources the browser tests import are read through a build's path too, and vitest's, bar's and sim's imports are left out", () =>
	withRepo(
		{
			"apps/web/e2e/steps/shell.ts":
				'import { a } from "../../src/lib/device-name";\nimport "./product";\n',
			"apps/web/e2e/journeys/x.spec.ts":
				'const m = await import("../../src/lib/lazy");\n',
			"apps/web/e2e/stacks.test.ts": 'import "../src/lib/unit";\n',
			"apps/web/e2e/bar/check.ts": 'import "../../src/lib/bar";\n',
			"apps/web/e2e/sim/check.ts": 'import "../../src/lib/sim";\n',
			"apps/web/playwright.config.ts":
				'import { h } from "../runtime/dist/src/host/config/index.js";\n',
			...Object.fromEntries(
				["device-name", "lazy", "unit", "bar", "sim"].map((n) => [
					`${FE}/lib/${n}.ts`,
					"",
				]),
			),
			[`${API}/host/config/index.ts`]: "",
		},
		(root) =>
			assert.deepEqual([...harnessSources(root)].sort(), [
				`${API}/host/config/index.ts`,
				`${FE}/lib/device-name.ts`,
				`${FE}/lib/lazy.ts`,
			]),
	));

test("a source the browser tests import, or one it uses, reaches every area", () => {
	const ctx = {
		areas: AREAS,
		graph: GRAPH,
		harness: new Set([`${FE}/components/settings/Form.tsx`]),
	};
	assert.deepEqual(
		[
			areasForPaths([`${FE}/lib/shared.ts`], ctx).all,
			areasForPaths([`${FE}/lib/pane-model.ts`], ctx).all,
		],
		[
			`${FE}/lib/shared.ts reaches ${FE}/components/settings/Form.tsx, which the e2e tests import`,
			null,
		],
	);
});

test("an area tag is read whole, so a malformed one stays malformed for the unknown-area guard", () => {
	assert.deepEqual(
		areaTags(
			"// Areas (#1419): @area:thread/Unknown @area:thread_typo\n@pr2 @area:thread/panel/pr\nFeature: x",
		),
		["thread/Unknown", "thread/panel/pr", "thread_typo"],
	);
});
