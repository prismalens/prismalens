// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Linux browser runners by area (#1419), for scripts/ci-plan.mjs. A full run packs every spec onto
// eight runners grouped by area. A ready PR whose change can be placed runs only the specs of the areas it
// reaches (scripts/lib/areas.mjs), on fewer runners; anything it cannot place runs them all.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { areasForPaths, CORE, loadAll, loadSpecs, related } from "./areas.mjs";

/** Each spec's seconds on one worker and the basic journeys' wall seconds, from a full run's reports. */
export const DURATIONS_FILE = "apps/web/e2e/durations.json";
/** A Linux runner's Playwright workers; the runners a full run takes, as the numeric shards did. */
const WORKERS = 4;
const FULL_RUNNERS = 8;
/** Seconds of tests a selected run's runner should take, and the minutes a runner spends before its first test. */
const TARGET = 320;
const SETUP_MINUTES = 4;
const FRONTEND = "apps/web/";

/** @typedef {{ basicSeconds: number, specs: Record<string, number> }} Durations */
/** @typedef {{ name: string, specs: string, basic: string, shard?: string }} Runner */
/** @typedef {{ linux: (number | string)[], bins: Record<string, Runner>, minutes: number }} Runners */

/**
 * The specs a change runs: its changed specs, `core` ones, untagged ones, and those tagged with an area
 * it reaches, an ancestor of one or a descendant of one.
 * @param {{ areas: string[], specs: string[], tags: Record<string, string[]> }} input
 */
export function selectSpecs({ areas, specs, tags }) {
	return Object.keys(tags).filter(
		(s) =>
			specs.includes(s) ||
			tags[s].length === 0 ||
			tags[s].some((t) => t === CORE || areas.some((a) => related(t, a))),
	);
}

/** Longest first onto the least loaded; returns each holder's names, specs and seconds. */
function pack(
	/** @type {{ name: string, seconds: number, specs: string[] }[]} */ units,
	/** @type {number} */ k,
) {
	const held = Array.from({ length: k }, () => ({
		names: /** @type {string[]} */ ([]),
		specs: /** @type {string[]} */ ([]),
		seconds: 0,
	}));
	const order = [...units].sort(
		(a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name),
	);
	for (const u of order) {
		const at = held.reduce(
			(m, h, i) => (h.seconds < held[m].seconds ? i : m),
			0,
		);
		held[at].names.push(u.name);
		held[at].specs.push(...u.specs);
		held[at].seconds += u.seconds;
	}
	return held;
}

/**
 * Packs specs onto runners by area: an area's specs share a runner, a big area splits into numbered parts,
 * and small areas share one. The basic journeys split evenly across them.
 * @param {{ specs: string[], tags: Record<string, string[]>, durations: Durations, runners?: number }} input
 * `runners` fixes the count; without it, the fewest that keep each near TARGET seconds.
 * @returns {Runners}
 */
export function bins({ specs, tags, durations, runners }) {
	const measured = Object.values(durations.specs).sort((a, b) => a - b);
	const median = measured[Math.floor(measured.length / 2)] ?? 0;
	const wall = (/** @type {string} */ s) =>
		(durations.specs[s] ?? median) / WORKERS;
	const total = specs.reduce((n, s) => n + wall(s), 0);
	const k =
		runners ??
		Math.min(
			FULL_RUNNERS,
			Math.max(1, Math.ceil((total + durations.basicSeconds) / TARGET)),
		);
	const target = total / k;
	const top = (/** @type {string} */ s) => (tags[s]?.[0] ?? CORE).split("/")[0];
	// A spec longer than a runner's share takes runners of its own, Playwright splitting its tests (`--shard`).
	const heavy = specs
		.filter((s) => wall(s) > target)
		.flatMap((s) => {
			const parts = Math.ceil(wall(s) / target);
			return Array.from({ length: parts }, (_, i) => ({
				name: `${s.slice(s.lastIndexOf("/") + 1).replace(/\.(spec\.ts|feature)$/, "")} ${i + 1}/${parts}`,
				seconds: wall(s) / parts,
				specs: [s],
				shard: `${i + 1}/${parts}`,
			}));
		});
	const split = heavy.length < k ? heavy : [];
	const rest = specs.filter((s) => !split.some((h) => h.specs[0] === s));
	/** @type {Map<string, string[]>} */
	const groups = new Map();
	for (const s of rest) groups.set(top(s), [...(groups.get(top(s)) ?? []), s]);
	// Areas split at half a runner's share, so the packing has pieces small enough to even the runners out.
	const piece =
		rest.reduce((n, s) => n + wall(s), 0) / (k - split.length) / 2 || 1;
	const units = [...groups].flatMap(([name, list]) => {
		const seconds = list.reduce((n, s) => n + wall(s), 0);
		const parts = Math.min(list.length, Math.ceil(seconds / piece));
		if (parts <= 1) return [{ name, seconds, specs: list }];
		return pack(
			list.map((s) => ({ name: s, seconds: wall(s), specs: [s] })),
			parts,
		).map((h, i) => ({
			name: `${name} ${i + 1}/${parts}`,
			seconds: h.seconds,
			specs: h.specs,
		}));
	});
	const held = [
		...split.map((h) => ({
			names: [h.name],
			specs: h.specs,
			seconds: h.seconds,
			shard: h.shard,
		})),
		...pack(units, k - split.length),
	];
	const label = (/** @type {string[]} */ names) =>
		names.length === 0
			? "basic journeys"
			: names.length > 3
				? `${names.slice(0, 3).join(", ")} +${names.length - 3}`
				: names.join(", ");
	const basic = durations.basicSeconds / k;
	return {
		linux: [...held.map((_, i) => i + 1), "reset-1", "reset-2"],
		bins: Object.fromEntries(
			held.map((h, i) => [
				i + 1,
				{
					name: label([...h.names].sort()),
					specs: h.specs
						.map((s) => s.slice(FRONTEND.length))
						.sort()
						.join(" "),
					basic: `${i + 1}/${k}`,
					...("shard" in h ? { shard: h.shard } : {}),
				},
			]),
		),
		minutes:
			Math.round(
				held.reduce((n, h) => n + SETUP_MINUTES + (basic + h.seconds) / 60, 0) *
					10,
			) / 10,
	};
}

/** The repo path of a spec a Playwright report names relative to the config's testDir. */
function specId(/** @type {string} */ file) {
	const f = file.replaceAll("\\", "/");
	const feature = f.match(/(?:^|\/)features\/([^/]+)\.feature\.spec\.js$/);
	if (feature) return `${FRONTEND}e2e/features/${feature[1]}.feature`;
	return /^journeys\/[^/]+\.spec\.ts$/.test(f)
		? `${FRONTEND}e2e/${f}`
		: undefined;
}

/** Every test in a Playwright json report, with the file of the spec that holds it. */
function* tests(/** @type {any} */ suite) {
	for (const spec of suite.specs ?? [])
		for (const t of spec.tests ?? [])
			yield { file: spec.file ?? suite.file, test: t };
	for (const child of suite.suites ?? []) yield* tests(child);
}

/**
 * Durations from a full run's json reports: the main projects' per spec, and the basic journeys' (two workers).
 * A test's time is its first attempt's.
 * @param {any[]} main
 * @param {any[]} basic
 * @returns {Durations}
 */
export function recordDurations(main, basic) {
	/** @type {Record<string, number>} */
	const ms = {};
	for (const report of main)
		for (const { file, test } of tests(report)) {
			const id = specId(file);
			if (id) ms[id] = (ms[id] ?? 0) + (test.results?.[0]?.duration ?? 0);
		}
	let basicMs = 0;
	for (const report of basic)
		for (const { test } of tests(report))
			basicMs += test.results?.[0]?.duration ?? 0;
	return {
		basicSeconds: Math.round(basicMs / 1000 / 2),
		specs: Object.fromEntries(
			Object.keys(ms)
				.sort()
				.map((id) => [id, Math.round(ms[id] / 1000)]),
		),
	};
}

/** A listed or run test file as the runners name it, relative to apps/web. */
const localId = (/** @type {string} */ file) =>
	specId(file)?.slice(FRONTEND.length) ?? `e2e/${file.replaceAll("\\", "/")}`;

/** The specs a runner holds, relative to apps/web. */
const specsOf = (/** @type {Runner} */ runner) =>
	runner.specs.split(" ").filter(Boolean);

/**
 * The test files Playwright lists that no runner holds and the selection does not name as skipped: a spec
 * outside the dirs the planner reads. A basic journey runs in its own step.
 * @param {any[]} listings `playwright test --list --reporter=json` reports
 * @param {Record<string, Runner>} runners
 * @param {string[]} [skipped] repo-relative
 */
export function unplanned(listings, runners, skipped = []) {
	const held = new Set([
		...Object.values(runners).flatMap(specsOf),
		...skipped.map((s) => s.slice(FRONTEND.length)),
	]);
	const files = new Set();
	for (const listing of listings)
		for (const { file, test } of tests(listing)) {
			if (test.projectName === "pair") continue;
			const local = localId(file);
			if (!held.has(local)) files.add(local);
		}
	return [...files].sort();
}

/** Every test of a report by what names it in a listing and in a run alike, with its file. */
function* named(/** @type {any} */ suite, /** @type {string[]} */ path = []) {
	for (const spec of suite.specs ?? [])
		for (const t of spec.tests ?? []) {
			if (t.projectName === "pair") continue;
			const file = localId(spec.file ?? suite.file);
			yield {
				file,
				id: [t.projectName, file, ...path, spec.title].join(" › "),
				results: t.results ?? [],
			};
		}
	for (const child of suite.suites ?? [])
		yield* named(child, child.title ? [...path, child.title] : path);
}

/**
 * What a selected run did not run of what its plan promised, from Playwright's own listing and each runner's
 * reports: a runner that sent no report, or a listed test of a planned spec that no runner ran.
 * A spec whose every test is `@reset-data` or quarantined is not in the listing; the reset legs run it.
 * @param {{ listing: any, reports: Record<string, { main?: any, basic?: any }>, runners: Record<string, Runner> }} input
 * @returns {string[]}
 */
export function unrun({ listing, reports, runners }) {
	const planned = new Set(Object.values(runners).flatMap(specsOf));
	const listed = [...named(listing)].filter((t) => planned.has(t.file));
	if (listed.length === 0) return ["the listing holds no test of the plan"];
	const files = new Set(listed.map((t) => t.file));
	/** @type {string[]} */
	const missing = [];
	/** @type {Set<string>} */
	const ran = new Set();
	for (const [id, runner] of Object.entries(runners)) {
		const { main, basic } = reports[id] ?? {};
		if (!main && specsOf(runner).some((s) => files.has(s)))
			missing.push(`runner ${id} sent no report of its specs`);
		if (![...(basic ? named(basic) : [])].some((t) => t.results.length > 0))
			missing.push(`runner ${id} ran no basic journey`);
		for (const t of main ? named(main) : [])
			if (t.results.length > 0) ran.add(t.id);
	}
	return [...missing, ...listed.map((t) => t.id).filter((t) => !ran.has(t))];
}

const JOURNEYS = `${FRONTEND}e2e/journeys/`;
/** A first start and a thread in a project: a selected run always holds them, whatever the change reaches. */
const SMOKE = [
	`${JOURNEYS}first-run.spec.ts`,
	`${JOURNEYS}project-thread.spec.ts`,
];
/** Every gallery state's words and roles, which any page or component can change. */
const GALLERY = `${JOURNEYS}gallery-aria.spec.ts`;
/** GitHub lists no more of a PR's files than this. */
const LISTED_MAX = 3000;
/** A test that covers a registered behaviour row; `behaviour` in e2e-browser.yml needs every spec's report. */
const BEHAVIOUR = /@behaviour:/;

/**
 * Why a change must run every spec whatever areas it reaches, or null: a deleted or renamed-away file, whose
 * importers are gone from the graph, or a test file that covers a behaviour row on either side of the change.
 * @param {{ files: string[], ignore: (file: string) => boolean, now: (file: string) => string | null, was: (file: string) => string | null }} input
 * `now` and `was` read a file after and before the change; null when it is not there.
 * @returns {string | null}
 */
export function wholeSuite({ files, ignore, now, was }) {
	for (const file of files) {
		if (ignore(file) || file.endsWith(".md")) continue;
		const text = now(file);
		if (text === null) return `${file} is deleted or renamed`;
		if (
			/\.(test|spec)\.tsx?$|\.feature$/.test(file) &&
			(BEHAVIOUR.test(text) || BEHAVIOUR.test(was(file) ?? ""))
		)
			return `${file} covers a behaviour row`;
	}
	return null;
}

/**
 * @typedef {{ all: string } | { areas: string[], specs: string[], skipped: string[], runners: Runners }} Selection
 * `all` says why every spec runs; else the specs that run, repo-relative, and those left to main's run.
 * @typedef {{ full: Runners, selection: Selection }} E2EPlan
 */

/**
 * Every spec on eight area runners, and what a PR's change selects of them (`all` for any other event).
 * @param {{ root: string, files: string[], event: string, ignore: (file: string) => boolean, was: (file: string) => string | null, load?: typeof loadAll }} input
 * @returns {Promise<E2EPlan>}
 */
export async function planE2e({
	root,
	files,
	event,
	ignore,
	was,
	load = loadAll,
}) {
	/** @type {Durations} */
	const durations = JSON.parse(
		readFileSync(join(root, DURATIONS_FILE), "utf8"),
	);
	const tags = loadSpecs(root);
	const every = Object.keys(tags);
	const full = bins({ specs: every, tags, durations, runners: FULL_RUNNERS });
	const all = (/** @type {string} */ why) => ({
		full,
		selection: { all: why },
	});
	if (event !== "pull_request") return all(event);
	if (files.length === 0) return all("no changed files listed");
	if (files.length >= LISTED_MAX)
		return all("the changed files list is cut short");
	const whole = wholeSuite({
		files,
		ignore,
		was,
		now: (f) =>
			existsSync(join(root, f)) ? readFileSync(join(root, f), "utf8") : null,
	});
	if (whole) return all(whole);
	const reach = areasForPaths(files, await load(root), ignore);
	if (reach.all) return all(reach.all);
	const always = [
		...SMOKE,
		...(files.some((f) => f.startsWith(`${FRONTEND}src/`)) ? [GALLERY] : []),
	];
	const gone = always.find((s) => !every.includes(s));
	if (gone) return all(`${gone}, which every selected run holds, is missing`);
	const specs = selectSpecs({
		areas: reach.areas,
		specs: [...reach.specs, ...always],
		tags,
	});
	const runners = bins({ specs, tags, durations });
	if (
		specs.length === every.length ||
		Object.keys(runners.bins).length >= FULL_RUNNERS
	)
		return all("the change reaches too many specs to save a runner");
	return {
		full,
		selection: {
			areas: reach.areas,
			specs,
			skipped: every.filter((s) => !specs.includes(s)),
			runners,
		},
	};
}
