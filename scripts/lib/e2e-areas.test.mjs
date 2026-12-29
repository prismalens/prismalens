// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The Linux browser runners by area: which specs a change runs and how they pack onto runners. */
import "./test-temp.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { loadSpecs } from "./areas.mjs";
import {
	bins,
	failedSpecs,
	planE2e,
	recordDurations,
	selectSpecs,
	smokeSpecs,
	unplanned,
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

test("the failed specs are those with a test whose first attempt did not pass, a flaky one included", () => {
	assert.deepEqual(
		failedSpecs([
			report([
				["journeys/a.spec.ts", "passed", 1],
				["journeys/b.spec.ts", "failed", 1],
				["journeys/c.spec.ts", "timedOut", 1],
				["journeys/d.spec.ts", "skipped", 1],
			]),
		]),
		[`${J}/b.spec.ts`, `${J}/c.spec.ts`],
	);
});

test("on this repo, every spec and every basic-journey share runs exactly once across the eight full-run runners, and a push has no shadow subset", async () => {
	const root = join(import.meta.dirname, "..", "..");
	const plan = await planE2e({
		root,
		files: [],
		event: "push",
		ignore: () => false,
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
			plan.shadow,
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

test("on this repo, a PR changing the About settings shadows the settings and core specs onto fewer runners", async () => {
	const root = join(import.meta.dirname, "..", "..");
	const plan = await planE2e({
		root,
		files: ["apps/web/src/components/settings/AboutSettings.tsx"],
		event: "pull_request",
		ignore: () => false,
	});
	assert.ok("areas" in plan.shadow, JSON.stringify(plan.shadow));
	if (!("areas" in plan.shadow)) return;
	assert.deepEqual(plan.shadow.areas, ["settings", "settings/about"]);
	assert.ok(plan.shadow.specs.includes(`${J}/release-channel.spec.ts`));
	assert.ok(!plan.shadow.specs.includes(`${J}/thread-list.spec.ts`));
	assert.ok(plan.shadow.runners.minutes < plan.full.minutes);
	assert.deepEqual(plan.shadow.smoke, {
		specs: [
			"apps/web/e2e/features/first-run.feature",
			`${J}/first-run.spec.ts`,
			`${J}/gallery-aria.spec.ts`,
			`${J}/project-thread.spec.ts`,
		],
	});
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
	assert.deepEqual(
		unplanned([listing], {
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
		}),
		["e2e/extra/stray.spec.ts", "e2e/journeys/brand-new.spec.ts"],
	);
});

test("the smoke candidate adds what a change calls for to a first start and a project thread, or runs everything", () => {
	const root = join(import.meta.dirname, "..", "..");
	const specs = Object.keys(loadSpecs(root));
	const of = (/** @type {string[]} */ ...files) =>
		smokeSpecs({ files, specs, ignore: (f) => f.endsWith(".md") });
	const base = [
		"apps/web/e2e/features/first-run.feature",
		`${J}/first-run.spec.ts`,
		`${J}/project-thread.spec.ts`,
	];
	const plus = (/** @type {string[]} */ ...more) => ({
		specs: [...base, ...more].sort(),
	});
	const gallery = `${J}/gallery-aria.spec.ts`;
	const approval = `${J}/ask-long-command.spec.ts`;
	for (const spec of [...base, gallery, approval])
		assert.ok(specs.includes(spec), spec);
	// The entry, route and build files of the change that renamed a gallery label (#1871).
	for (const file of [
		"apps/web/index.html",
		"apps/web/package.json",
		"apps/web/vite.config.ts",
		"apps/web/chunk-plan.ts",
		"apps/web/src/main.tsx",
		"apps/web/src/router.tsx",
		"apps/web/src/routeTree.gen.ts",
		"apps/web/src/routes/__root.tsx",
		"apps/web/src/design/gallery.kit.tsx",
		"apps/web/e2e/aria/status-labels.aria.yml",
	])
		assert.deepEqual(of(file), plus(gallery), file);
	for (const file of [
		"apps/web/src/components/shared/AskCommand.tsx",
		"apps/web/src/components/thread/composer/AskDock.tsx",
		"apps/web/src/components/thread/AskAgent.tsx",
	])
		assert.deepEqual(of(file), plus(gallery, approval), file);
	for (const file of [
		"apps/runtime/src/bootstrap/main.ts",
		"apps/runtime/src/agents/x.ts",
		"apps/web/src/a.test.tsx",
		"docs/a.md",
	])
		assert.deepEqual(of(file), plus(), file);
	assert.deepEqual(
		of(`${J}/thread-list.spec.ts`),
		plus(`${J}/thread-list.spec.ts`),
	);
	for (const file of [
		"apps/web/e2e/steps/fixtures.ts",
		"apps/runtime/src/threads/x.ts",
		"packages/wire/src/index.ts",
		"pnpm-lock.yaml",
		"some/new/path.ts",
	])
		assert.deepEqual(
			of("apps/web/src/main.tsx", file),
			{ all: `no smoke rule names ${file}` },
			file,
		);
});
