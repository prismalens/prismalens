// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** Which e2e specs a change reaches, by the app's route sections, and how they pack onto runners. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import {
	areasOf,
	bins,
	classify,
	frontendGraph,
	recordMap,
	routeSection,
	selectSpecs,
	urlSection,
} from "./e2e-areas.mjs";

test("a route file's section is the first segment of the URL it serves", () => {
	const cases = {
		"_authenticated/settings/index.tsx": "settings",
		"_authenticated/settings/route.tsx": "settings",
		"_authenticated/index.tsx": "index",
		"_authenticated/events.tsx": "events",
		"_authenticated/threads/$id.tsx": "threads",
		"_authenticated/schedules/$id_.runs.$runId.tsx": "schedules",
		"[_]design.tsx": "_design",
		"welcome.tsx": "welcome",
		"pair.tsx": "pair",
		"__root.tsx": null,
		"_authenticated.tsx": null,
	};
	assert.deepEqual(
		Object.fromEntries(Object.keys(cases).map((f) => [f, routeSection(f)])),
		cases,
	);
});

test("a visited URL's section is its first path segment, and / is index", () => {
	assert.deepEqual(
		[
			"http://localhost:3000/",
			"http://localhost:3000/settings?tab=models",
			"http://localhost:3000/incidents/abc/conversation",
			"http://localhost:3000/_design/picker",
			"about:blank",
			"chrome-error://chromewebdata/",
		].map(urlSection),
		["index", "settings", "incidents", "_design", undefined, undefined],
	);
});

/** @type {string} */
let root;
/** @param {Record<string, string>} files */
const tree = (files) => {
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
};
const src = "packages/frontend/src";

before(() => {
	root = mkdtempSync(join(tmpdir(), "e2e-areas-"));
	tree({
		[`${src}/routes/__root.tsx`]: `import { Shell } from "@/components/shell/Shell";`,
		[`${src}/routes/_authenticated.tsx`]: `import "../registry/registry.gen";`,
		[`${src}/routes/_authenticated/settings/index.tsx`]: `import { Form } from "../../../components/settings/Form";\nimport { Both } from "@/components/both";`,
		[`${src}/routes/_authenticated/threads/$id.tsx`]: `import { Both } from "@/components/both";\nconst Lazy = () => import("@/components/thread/Lazy");`,
		[`${src}/routes/[_]design.tsx`]: `const pages = import.meta.glob("../design/*.gallery.tsx");`,
		[`${src}/routeTree.gen.ts`]: `import "./routes/_authenticated/settings/index";\nimport "./routes/__root";`,
		[`${src}/components/settings/Form.tsx`]: `import { Field } from "./Field";`,
		[`${src}/components/settings/Field.tsx`]: "export const Field = 1;",
		[`${src}/components/both.ts`]: "export const Both = 1;",
		[`${src}/components/thread/Lazy.tsx`]: "export default 1;",
		[`${src}/components/shell/Shell.tsx`]: `import { Kit } from "../kit/Kit";`,
		[`${src}/components/kit/Kit.tsx`]: "export const Kit = 1;",
		[`${src}/components/kit/Picker.tsx`]: "export const Picker = 1;",
		[`${src}/design/picker.gallery.tsx`]: `import { Picker } from "@/components/kit/Picker";`,
		[`${src}/registry/registry.gen.ts`]: `export const m = import.meta.glob(["../**/*.actions.ts", "!../**/skip.actions.ts"], { eager: true });`,
		[`${src}/components/threads.actions.ts`]: "export default 1;",
		[`${src}/components/orphan.ts`]: "export const orphan = 1;",
	});
});
after(() => rmSync(root, { recursive: true, force: true }));

test("a changed frontend file reaches the sections of the routes that import it", () => {
	const graph = frontendGraph(root);
	assert.deepEqual(
		{
			field: areasOf(`${src}/components/settings/Field.tsx`, graph),
			both: areasOf(`${src}/components/both.ts`, graph),
			lazy: areasOf(`${src}/components/thread/Lazy.tsx`, graph),
			picker: areasOf(`${src}/components/kit/Picker.tsx`, graph),
			route: areasOf(`${src}/routes/_authenticated/threads/$id.tsx`, graph),
		},
		{
			field: ["settings"],
			both: ["settings", "threads"],
			lazy: ["threads"],
			picker: ["_design"],
			route: ["threads"],
		},
	);
});

test("a file the root layout reaches, by import or by glob, reaches every section", () => {
	const graph = frontendGraph(root);
	assert.deepEqual(
		[
			areasOf(`${src}/components/kit/Kit.tsx`, graph),
			areasOf(`${src}/components/threads.actions.ts`, graph),
			areasOf(`${src}/routes/__root.tsx`, graph),
		],
		["all", "all", "all"],
	);
});

test("a file no route reaches, or one missing from the graph, reaches every section", () => {
	const graph = frontendGraph(root);
	assert.deepEqual(
		[
			areasOf(`${src}/components/orphan.ts`, graph),
			areasOf(`${src}/components/new-file.tsx`, graph),
		],
		["all", "all"],
	);
});

/** A classifier with a graph that answers by name, so these cases read as the rule. */
const graphAnswers = {
	[`${src}/components/settings/Form.tsx`]: ["settings"],
	[`${src}/components/kit/Kit.tsx`]: "all",
};
const classifyAll = (/** @type {string[]} */ files) =>
	classify(files, {
		areasOf: (f) => graphAnswers[f] ?? "all",
		e2eFree: (f) => /^docs\//.test(f) || f.endsWith(".md"),
	});

test("each path a change touches selects its sections, its own spec, nothing, or everything", () => {
	assert.deepEqual(
		{
			settings: classifyAll([`${src}/components/settings/Form.tsx`]),
			kit: classifyAll([`${src}/components/kit/Kit.tsx`]),
			unitTests: classifyAll([
				`${src}/components/settings/Form.test.tsx`,
				`${src}/test/render.tsx`,
				"packages/api/src/modules/schedules/schedules.service.spec.ts",
				"packages/api/test/scenarios/limits-replay.int.spec.ts",
				"docs/ci.md",
			]),
			spec: classifyAll([
				"packages/frontend/e2e/journeys/schedules.spec.ts",
				"packages/frontend/e2e/features/settings.feature",
			]),
		},
		{
			settings: {
				areas: ["settings"],
				specs: [],
				all: null,
			},
			kit: {
				areas: [],
				specs: [],
				all: `${src}/components/kit/Kit.tsx reaches every route section`,
			},
			unitTests: { areas: [], specs: [], all: null },
			spec: {
				areas: [],
				specs: [
					"e2e/journeys/schedules.spec.ts",
					"e2e/features/settings.feature",
				],
				all: null,
			},
		},
	);
});

test("api source, e2e support files, frontend config and unknown paths select everything", () => {
	const cases = {
		"packages/api/src/modules/schedules/schedules.service.ts":
			"packages/api/src/modules/schedules/schedules.service.ts is api source",
		"packages/frontend/e2e/steps/fixtures.ts":
			"packages/frontend/e2e/steps/fixtures.ts is e2e support",
		"packages/frontend/e2e/areas.json":
			"packages/frontend/e2e/areas.json is e2e support",
		"packages/frontend/playwright.config.ts":
			"packages/frontend/playwright.config.ts is on no area rule",
		"packages/frontend/package.json":
			"packages/frontend/package.json is on no area rule",
		"packages/@prismalens/contracts/src/index.ts":
			"packages/@prismalens/contracts/src/index.ts is on no area rule",
		"pnpm-lock.yaml": "pnpm-lock.yaml is on no area rule",
		".github/workflows/e2e-browser.yml":
			".github/workflows/e2e-browser.yml is on no area rule",
	};
	assert.deepEqual(
		Object.fromEntries(
			Object.keys(cases).map((f) => [f, classifyAll([f]).all]),
		),
		cases,
	);
});

const MAP = {
	basicSeconds: 960,
	specs: {
		"e2e/journeys/settings-harness.spec.ts": {
			areas: ["settings"],
			seconds: 320,
		},
		"e2e/journeys/thread-list.spec.ts": {
			areas: ["index", "threads"],
			seconds: 160,
		},
		"e2e/journeys/schedules.spec.ts": {
			areas: ["schedules", "settings"],
			seconds: 40,
		},
		"e2e/journeys/no-nav.spec.ts": { areas: [], seconds: 20 },
		"e2e/features/picker.feature": { areas: ["_design"], seconds: 1300 },
	},
};
const UNIVERSE = [
	...Object.keys(MAP.specs),
	"e2e/journeys/brand-new.spec.ts",
].sort();

test("the selected specs are those visiting a selected section, those that visit none or are unmapped, and the changed ones", () => {
	assert.deepEqual(
		selectSpecs({
			areas: ["settings"],
			specs: ["e2e/features/picker.feature"],
			map: MAP,
			universe: UNIVERSE,
		}),
		[
			"e2e/features/picker.feature",
			"e2e/journeys/brand-new.spec.ts",
			"e2e/journeys/no-nav.spec.ts",
			"e2e/journeys/schedules.spec.ts",
			"e2e/journeys/settings-harness.spec.ts",
		],
	);
});

test("selected specs pack onto the fewest runners that keep each under the target, the basic journeys split across them", () => {
	const plan = bins({
		specs: [
			"e2e/journeys/settings-harness.spec.ts",
			"e2e/journeys/schedules.spec.ts",
			"e2e/journeys/no-nav.spec.ts",
			"e2e/journeys/brand-new.spec.ts",
		],
		map: MAP,
		workers: 4,
		target: 320,
	});
	// Tests: (320 + 40 + 20 + median 160) / 4 = 135 s, basic 960 s: 1095 s over 320 s is 4 runners.
	assert.deepEqual(plan, {
		linux: [1, 2, 3, 4, "reset-1", "reset-2"],
		bins: {
			1: {
				name: "settings",
				specs: "e2e/journeys/settings-harness.spec.ts",
				basic: "1/4",
			},
			2: {
				name: "core",
				specs: "e2e/journeys/brand-new.spec.ts",
				basic: "2/4",
			},
			3: {
				name: "schedules, settings",
				specs: "e2e/journeys/schedules.spec.ts",
				basic: "3/4",
			},
			4: { name: "core", specs: "e2e/journeys/no-nav.spec.ts", basic: "4/4" },
		},
	});
});

test("a runner's name lists every area its specs visit, at most three", () => {
	const plan = bins({
		specs: Object.keys(MAP.specs),
		map: { basicSeconds: 0, specs: MAP.specs },
		workers: 1,
		target: 100_000,
	});
	assert.deepEqual(plan.bins[1].name, "_design, index, schedules +2");
});

test("a map recorded from a run's reports keeps each spec's visited sections and its tests' seconds", () => {
	const test_ = (/** @type {string[]} */ areas, /** @type {number} */ ms) => ({
		annotations: areas.map((description) => ({ type: "area", description })),
		results: [{ duration: ms, annotations: [] }],
	});
	const report = {
		suites: [
			{
				file: "journeys/thread-list.spec.ts",
				specs: [
					{
						file: "journeys/thread-list.spec.ts",
						tests: [test_(["threads", "index"], 100_000)],
					},
					{
						file: "journeys/thread-list.spec.ts",
						tests: [test_(["threads"], 60_400)],
					},
				],
				suites: [],
			},
			{
				file: ".features-gen/e2e/features/picker.feature.spec.js",
				specs: [],
				suites: [
					{
						specs: [
							{
								file: ".features-gen/e2e/features/picker.feature.spec.js",
								tests: [test_(["_design"], 2_000)],
							},
						],
					},
				],
			},
			{
				file: "pair.setup.ts",
				specs: [{ file: "pair.setup.ts", tests: [test_([], 9_000)] }],
			},
		],
	};
	const basic = {
		suites: [
			{
				file: "journeys/basic-journeys.spec.ts",
				specs: [
					{
						file: "journeys/basic-journeys.spec.ts",
						tests: [test_(["settings"], 400_000)],
					},
				],
			},
		],
	};
	assert.deepEqual(recordMap([report], [basic]), {
		basicSeconds: 200,
		specs: {
			"e2e/features/picker.feature": { areas: ["_design"], seconds: 2 },
			"e2e/journeys/thread-list.spec.ts": {
				areas: ["index", "threads"],
				seconds: 160,
			},
		},
	});
});
