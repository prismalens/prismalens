// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The Linux browser runners by area: which specs a change runs and how they pack onto runners. */
import "./test-temp.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { areasForPaths, loadAll } from "./areas.mjs";
import {
	bins,
	planE2e,
	recordDurations,
	selectSpecs,
	unplanned,
	unrun,
	wholeSuite,
} from "./e2e-areas.mjs";

const J = "apps/web/e2e/journeys";
const TAGS = {
	[`${J}/shell.spec.ts`]: ["core"],
	[`${J}/thread-list.spec.ts`]: ["thread"],
	[`${J}/composer-keys.spec.ts`]: ["thread/composer"],
	[`${J}/pr-pane.spec.ts`]: ["thread/panel/pr"],
	[`${J}/settings.spec.ts`]: ["settings"],
	[`${J}/schedules.spec.ts`]: ["schedules"],
	[`${J}/untagged.spec.ts`]: [],
};

test("a change runs core, untagged and changed specs, and those tagged with a reached area, its ancestor or its descendant", () => {
	assert.deepEqual(
		{
			composer: selectSpecs({
				areas: ["thread/composer"],
				specs: [],
				tags: TAGS,
			}),
			thread: selectSpecs({ areas: ["thread"], specs: [], tags: TAGS }),
			settings: selectSpecs({
				areas: ["settings"],
				specs: [`${J}/schedules.spec.ts`],
				tags: TAGS,
			}),
		},
		{
			composer: [
				`${J}/shell.spec.ts`,
				`${J}/thread-list.spec.ts`,
				`${J}/composer-keys.spec.ts`,
				`${J}/untagged.spec.ts`,
			],
			thread: [
				`${J}/shell.spec.ts`,
				`${J}/thread-list.spec.ts`,
				`${J}/composer-keys.spec.ts`,
				`${J}/pr-pane.spec.ts`,
				`${J}/untagged.spec.ts`,
			],
			settings: [
				`${J}/shell.spec.ts`,
				`${J}/settings.spec.ts`,
				`${J}/schedules.spec.ts`,
				`${J}/untagged.spec.ts`,
			],
		},
	);
});

const DURATIONS = {
	basicSeconds: 240,
	specs: {
		[`${J}/shell.spec.ts`]: 400,
		[`${J}/thread-list.spec.ts`]: 800,
		[`${J}/composer-keys.spec.ts`]: 400,
		[`${J}/pr-pane.spec.ts`]: 400,
		[`${J}/settings.spec.ts`]: 400,
		[`${J}/schedules.spec.ts`]: 80,
	},
};

test("a fixed runner count shards a spec bigger than a runner's share, splits a big area and runs every spec", () => {
	// Walls at four workers: thread-list 200 s, composer 100, pr 100, core 200 (shell and the untagged spec at
	// the median 400 s), settings 100, schedules 20. Four runners share 720 s: 180 s each, so thread-list takes
	// two runners of its own, and the rest pack onto two, core split in two.
	const plan = bins({
		specs: Object.keys(TAGS),
		tags: TAGS,
		durations: DURATIONS,
		runners: 4,
	});
	assert.deepEqual(plan, {
		linux: [1, 2, 3, 4, "reset-1", "reset-2"],
		bins: {
			1: {
				name: "thread-list 1/2",
				specs: "e2e/journeys/thread-list.spec.ts",
				basic: "1/4",
				shard: "1/2",
			},
			2: {
				name: "thread-list 2/2",
				specs: "e2e/journeys/thread-list.spec.ts",
				basic: "2/4",
				shard: "2/2",
			},
			3: {
				name: "core 1/2, settings, thread 2/2",
				specs:
					"e2e/journeys/pr-pane.spec.ts e2e/journeys/settings.spec.ts e2e/journeys/shell.spec.ts",
				basic: "3/4",
			},
			4: {
				name: "core 2/2, schedules, thread 1/2",
				specs:
					"e2e/journeys/composer-keys.spec.ts e2e/journeys/schedules.spec.ts e2e/journeys/untagged.spec.ts",
				basic: "4/4",
			},
		},
		// Four runners of 4 setup minutes, 240 s of basic journeys and 720 s of tests: 16 + 16 = 32.
		minutes: 32,
	});
});

test("without a count, a subset takes the fewest runners that keep each near 320 seconds", () => {
	const plan = bins({
		specs: [`${J}/settings.spec.ts`, `${J}/schedules.spec.ts`],
		tags: TAGS,
		durations: DURATIONS,
	});
	// 100 + 20 s of tests and 240 s of basic journeys: 360 s, two runners.
	assert.deepEqual(plan.linux, [1, 2, "reset-1", "reset-2"]);
	assert.deepEqual(
		Object.values(plan.bins).map((b) => [b.name, b.specs, b.basic]),
		[
			["settings", "e2e/journeys/settings.spec.ts", "1/2"],
			["schedules", "e2e/journeys/schedules.spec.ts", "2/2"],
		],
	);
	assert.equal(plan.minutes, 14);
});

const report = (/** @type {[string, string, number][]} */ rows) => ({
	suites: rows.map(([file, status, duration]) => ({
		file,
		specs: [{ file, tests: [{ results: [{ status, duration }] }] }],
	})),
});

test("durations sum each spec's first attempts, name features by their source, and halve the basic journeys' two workers", () => {
	assert.deepEqual(
		recordDurations(
			[
				report([
					["journeys/thread-list.spec.ts", "passed", 100_000],
					["journeys/thread-list.spec.ts", "failed", 60_400],
					[
						".features-gen/e2e/features/picker.feature.spec.js",
						"passed",
						2_000,
					],
					["pair.setup.ts", "passed", 9_000],
				]),
			],
			[report([["journeys/basic-journeys.spec.ts", "passed", 400_000]])],
		),
		{
			basicSeconds: 200,
			specs: {
				"apps/web/e2e/features/picker.feature": 2,
				"apps/web/e2e/journeys/thread-list.spec.ts": 160,
			},
		},
	);
});

test("on this repo, every spec and every basic-journey share runs exactly once across the eight full-run runners, and a push selects none", async () => {
	const root = join(import.meta.dirname, "..", "..");
	const plan = await planE2e({
		root,
		files: [],
		event: "push",
		ignore: () => false,
		was: () => null,
	});
	// Each spec runs whole on one runner, or as Playwright shards 1/n..n/n on n runners: no gap, no overlap.
	/** @type {Map<string, string[]>} */
	const parts = new Map();
	for (const b of Object.values(plan.full.bins))
		for (const s of b.specs.split(" ").filter(Boolean))
			parts.set(s, [...(parts.get(s) ?? []), b.shard ?? "whole"]);
	const once = (/** @type {string[]} */ got) => {
		const n = Number(got[0]?.split("/")[1]);
		const want =
			got[0] === "whole"
				? ["whole"]
				: Array.from({ length: n }, (_, i) => `${i + 1}/${n}`);
		return JSON.stringify([...got].sort()) === JSON.stringify(want.sort());
	};
	const basic = Object.values(plan.full.bins).map((b) => b.basic);
	const { loadSpecs } = await import("./areas.mjs");
	const every = Object.keys(loadSpecs(root)).map((s) =>
		s.slice("apps/web/".length),
	);
	assert.deepEqual(
		[
			[...parts.keys()].sort(),
			[...parts].filter(([, got]) => !once(got)),
			[...basic].sort(),
			plan.full.linux.length,
			plan.selection,
		],
		[
			every.sort(),
			[],
			Array.from({ length: 8 }, (_, i) => `${i + 1}/8`).sort(),
			10,
			{ all: "push" },
		],
	);
});

const ROOT = join(import.meta.dirname, "..", "..");
/** @type {ReturnType<typeof loadAll> | undefined} */
let repo;
/** The repo's graph, read once for the file. */
const loadRepo = () => {
	repo ??= loadAll(ROOT);
	return repo;
};
const planPr = (/** @type {string[]} */ files, over = {}) =>
	planE2e({
		root: ROOT,
		files,
		event: "pull_request",
		ignore: (f) => f === "scripts/ci-plan.mjs",
		was: () => null,
		load: loadRepo,
		...over,
	});
const ABOUT = "apps/web/src/components/settings/AboutSettings.tsx";

test("on this repo, a PR changing the About settings runs the settings, core and always-run specs on fewer runners, and names every other spec as skipped", async () => {
	const { full, selection } = await planPr([ABOUT, "scripts/ci-plan.mjs"]);
	assert.ok(!("all" in selection), JSON.stringify(selection));
	const { loadSpecs } = await import("./areas.mjs");
	const tags = loadSpecs(ROOT);
	const always = ["first-run", "project-thread", "gallery-states"].map(
		(n) => `${J}/${n}.spec.ts`,
	);
	const want = Object.keys(tags).filter(
		(s) =>
			always.includes(s) ||
			tags[s].length === 0 ||
			tags[s].some((t) => t === "core" || /^settings(\/about)?$/.test(t)) ||
			// Siblings under settings: the change reaches `settings` itself, which holds them.
			tags[s].some((t) => t.startsWith("settings/")),
	);
	const held = Object.values(selection.runners.bins)
		.flatMap((b) => b.specs.split(" "))
		.filter(Boolean)
		.map((s) => `apps/web/${s}`);
	assert.deepEqual(
		{
			areas: selection.areas,
			specs: selection.specs,
			all: [...selection.specs, ...selection.skipped].sort(),
			held: [...new Set(held)].sort(),
			legs: selection.runners.linux.slice(-2),
		},
		{
			areas: ["settings", "settings/about"],
			specs: want,
			all: Object.keys(tags).sort(),
			held: [...want].sort(),
			legs: ["reset-1", "reset-2"],
		},
	);
	assert.ok(selection.skipped.includes(`${J}/thread-list.spec.ts`));
	assert.ok(
		Object.keys(selection.runners.bins).length < Object.keys(full.bins).length,
	);
});

test("a change that cannot be placed runs every spec and says why", async () => {
	const why = async (/** @type {string[]} */ files, over = {}) => {
		const { selection } = await planPr([ABOUT, ...files], over);
		return "all" in selection ? selection.all : selection;
	};
	const { graph, ...rest } = await loadRepo();
	assert.deepEqual(
		{
			shared: await why(["apps/web/src/components/kit/Picker.tsx"]),
			support: await why(["apps/web/e2e/steps/fixtures.ts"]),
			config: await why(["apps/web/playwright.config.ts"]),
			lock: await why(["pnpm-lock.yaml"]),
			fake: await why(["scripts/fakes/fake-acp-agent.mjs"]),
			deleted: await why(["apps/web/src/components/settings/Gone.tsx"]),
			deletedSpec: await why([`${J}/gone.spec.ts`]),
			helper: await why(["apps/web/src/lib/device-name.ts"]),
			behaviour: await why([`${J}/picker-behaviour.spec.ts`]),
			graph: await why([], {
				load: async () => ({
					...rest,
					graph: { ...graph, unresolved: ["a.ts imports ./gone"] },
				}),
			}),
			push: await why([], { event: "push" }),
			queue: await why([], { event: "merge_group" }),
			cut: await why(Array(3000).fill(ABOUT)),
		},
		{
			shared: "apps/web/src/components/kit/Picker.tsx reaches core",
			support: "apps/web/e2e/steps/fixtures.ts is e2e support",
			config: "apps/web/playwright.config.ts is in no area's sources",
			lock: "pnpm-lock.yaml is in no area's sources",
			fake: "scripts/fakes/fake-acp-agent.mjs is in no area's sources",
			deleted:
				"apps/web/src/components/settings/Gone.tsx is deleted or renamed",
			deletedSpec: `${J}/gone.spec.ts is deleted or renamed`,
			helper:
				"apps/web/src/lib/device-name.ts reaches apps/web/src/lib/device-name.ts, which the e2e tests import",
			behaviour: `${J}/picker-behaviour.spec.ts covers a behaviour row`,
			graph:
				"the import graph is incomplete: a.ts imports ./gone does not resolve",
			push: "push",
			queue: "merge_group",
			cut: "the changed files list is cut short",
		},
	);
	const none = await planPr([]);
	assert.deepEqual(none.selection, { all: "no changed files listed" });
});

test("a behaviour row's test counts on either side of the change; docs, ignored paths and other tests do not", () => {
	const tag = 'test("@behaviour:menu.keys opens", () => {});';
	const of = (
		/** @type {string} */ file,
		/** @type {string | null} */ now,
		/** @type {string | null} */ was,
	) =>
		wholeSuite({
			files: [file],
			ignore: (f) => f.startsWith("scripts/"),
			now: () => now,
			was: () => was,
		});
	assert.deepEqual(
		[
			of("apps/web/src/a.test.tsx", tag, null),
			of("apps/web/src/a.test.tsx", "", tag),
			of("apps/web/src/a.test.tsx", "", ""),
			of("apps/web/src/a.ts", tag, tag),
			of("docs/gone.md", null, ""),
			of("scripts/gone.mjs", null, ""),
		],
		[
			"apps/web/src/a.test.tsx covers a behaviour row",
			"apps/web/src/a.test.tsx covers a behaviour row",
			null,
			null,
			null,
			null,
		],
	);
});

test("on this repo, the graph is complete enough to place a service that reads the database", async () => {
	const ctx = await loadRepo();
	assert.deepEqual(
		areasForPaths(["apps/runtime/src/threads/thread-status.service.ts"], ctx)
			.areas,
		["home", "projects", "thread"],
	);
});

test("a test file Playwright lists that no runner holds is unplanned; the pairing setup is not a test file", () => {
	const listing = report([
		["journeys/thread-list.spec.ts", "passed", 0],
		[".features-gen/e2e/features/picker.feature.spec.js", "passed", 0],
		["journeys/brand-new.spec.ts", "passed", 0],
		["extra/stray.spec.ts", "passed", 0],
	]);
	listing.suites.push({
		file: "pair.setup.ts",
		specs: [
			{ file: "pair.setup.ts", tests: [{ projectName: "pair", results: [] }] },
		],
	});
	const runners = {
		1: {
			name: "thread",
			specs: "e2e/journeys/thread-list.spec.ts",
			basic: "1/2",
		},
		2: {
			name: "thread/composer",
			specs: "e2e/features/picker.feature",
			basic: "2/2",
		},
	};
	assert.deepEqual(unplanned([listing], runners), [
		"e2e/extra/stray.spec.ts",
		"e2e/journeys/brand-new.spec.ts",
	]);
	// A selection's skipped specs are accounted for; a file it does not name still is not.
	assert.deepEqual(unplanned([listing], runners, [`${J}/brand-new.spec.ts`]), [
		"e2e/extra/stray.spec.ts",
	]);
});

/** A Playwright report: each row a file, a describe block, a test title and its results. */
const results = (
	/** @type {[string, string, string, string[]][]} */ rows,
	project = "chromium",
) => ({
	suites: rows.map(([file, block, title, statuses]) => ({
		title: file,
		file,
		suites: [
			{
				title: block,
				file,
				specs: [
					{
						title,
						file,
						tests: [
							{
								projectName: project,
								results: statuses.map((status) => ({ status })),
							},
						],
					},
				],
			},
		],
	})),
});

test("a selected run is complete only when each runner reported and every listed test of a planned spec ran", () => {
	const A = "journeys/a.spec.ts";
	const B = "journeys/b.spec.ts";
	const listing = results([
		[A, "menu", "opens", []],
		[A, "picker", "opens", []],
		[B, "list", "scrolls", []],
		["journeys/skipped.spec.ts", "x", "y", []],
	]);
	const runners = {
		1: { name: "a", specs: "e2e/journeys/a.spec.ts", basic: "1/2" },
		// The reset legs run first-use, so the listing holds none of it and no report is owed for it.
		2: {
			name: "b",
			specs: "e2e/journeys/b.spec.ts e2e/journeys/first-use.spec.ts",
			basic: "2/2",
		},
	};
	const basic = results(
		[["journeys/basic-journeys.spec.ts", "b", "c", ["passed"]]],
		"basic-journeys",
	);
	const a = results([
		[A, "menu", "opens", ["passed"]],
		[A, "picker", "opens", ["failed", "passed"]],
	]);
	const b = results([[B, "list", "scrolls", ["skipped"]]]);
	const of = (/** @type {any} */ reports, over = {}) =>
		unrun({ listing, runners, reports, ...over });
	const ok = { 1: { main: a, basic }, 2: { main: b, basic } };
	const scrolls =
		"chromium › e2e/journeys/b.spec.ts › journeys/b.spec.ts › list › scrolls";
	assert.deepEqual(
		{
			complete: of(ok),
			runnerGone: of({ 1: ok[1] }),
			noMain: of({ ...ok, 2: { basic } }),
			noBasic: of({ ...ok, 2: { main: b, basic: { suites: [] } } }),
			neverStarted: of({
				...ok,
				2: { main: results([[B, "list", "scrolls", []]]), basic },
			}),
			// Two tests of one title in one file are told apart by their block.
			oneOfTwo: of({
				...ok,
				1: { main: results([[A, "menu", "opens", ["passed"]]]), basic },
			}),
			emptyListing: of(ok, { listing: { suites: [] } }),
			resetOnly: of(
				{ 1: ok[1], 2: { basic } },
				{
					runners: {
						1: runners[1],
						2: { ...runners[2], specs: "e2e/journeys/first-use.spec.ts" },
					},
				},
			),
		},
		{
			complete: [],
			runnerGone: [
				"runner 2 sent no report of its specs",
				"runner 2 ran no basic journey",
				scrolls,
			],
			noMain: ["runner 2 sent no report of its specs", scrolls],
			noBasic: ["runner 2 ran no basic journey"],
			neverStarted: [scrolls],
			oneOfTwo: [
				"chromium › e2e/journeys/a.spec.ts › journeys/a.spec.ts › picker › opens",
			],
			emptyListing: ["the listing holds no test of the plan"],
			resetOnly: [],
		},
	);
});
