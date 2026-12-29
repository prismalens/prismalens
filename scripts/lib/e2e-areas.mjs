// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The Linux browser runners by area (#1419), for scripts/ci-plan.mjs. Every run packs every spec onto
// eight runners grouped by area. A PR also gets a shadow plan: the specs the areas its change reaches would
// run (scripts/lib/areas.mjs), the runners they would take and the minutes saved. Nothing is skipped yet.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { areasForPaths, CORE, loadAll, loadSpecs, related } from "./areas.mjs";

/** Each spec's seconds on one worker and the basic journeys' wall seconds, from a full run's reports. */
export const DURATIONS_FILE = "apps/web/e2e/durations.json";
/** A Linux runner's Playwright workers; the runners a full run takes, as the numeric shards did. */
const WORKERS = 4;
const FULL_RUNNERS = 8;
/** Seconds of tests a shadow runner should take, and the minutes a runner spends before its first test. */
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

/** The test files holding a test whose first attempt failed, in Playwright json reports. */
export function failedSpecs(/** @type {any[]} */ reports) {
	const failed = new Set();
	for (const report of reports)
		for (const { file, test } of tests(report)) {
			const id = specId(file);
			const first = test.results?.[0]?.status;
			if (id && first && first !== "passed" && first !== "skipped")
				failed.add(id);
		}
	return [...failed].sort();
}

/**
 * The test files Playwright lists that no runner holds: a spec outside the dirs the planner reads.
 * The listing's files are relative to the config's testDir; a basic journey runs in its own step.
 * @param {any[]} listings `playwright test --list --reporter=json` reports
 * @param {Record<string, Runner>} runners
 */
export function unplanned(listings, runners) {
	const held = new Set(
		Object.values(runners).flatMap((r) => r.specs.split(" ").filter(Boolean)),
	);
	const files = new Set();
	for (const listing of listings)
		for (const { file, test } of tests(listing)) {
			if (test.projectName === "pair") continue;
			const id = specId(file);
			const local = id
				? id.slice(FRONTEND.length)
				: `e2e/${file.replaceAll("\\", "/")}`;
			if (!held.has(local)) files.add(local);
		}
	return [...files].sort();
}

const E2E = "apps/web/e2e/";
const JOURNEYS = `${E2E}journeys/`;
/** What the candidate smoke check always runs: a first start and a thread in a project. */
const SMOKE = [
	`${E2E}features/first-run.feature`,
	`${JOURNEYS}first-run.spec.ts`,
	`${JOURNEYS}project-thread.spec.ts`,
];
const GALLERY = `${JOURNEYS}gallery-aria.spec.ts`;
const APPROVAL = `${JOURNEYS}ask-long-command.spec.ts`;
// Any page, route or build input can change a gallery state's words or keep it from mounting.
const WEB_APP =
	/^apps\/web\/(src\/|e2e\/aria\/|index\.html$|package\.json$|[\w.-]+\.(ts|json)$)/;
const APPROVAL_UI =
	/^apps\/web\/src\/components\/(shared|thread|thread\/composer)\/Ask\w*\.tsx?$/;
const STARTUP = /^apps\/runtime\/src\/(agents|bootstrap|cli|host)\//;

/**
 * A candidate smaller browser check for a ready PR, measured beside the full run and never applied: the
 * spec files it would run, or why it would run them all. A file no rule names runs them all.
 * @param {{ files: string[], specs: string[], ignore: (file: string) => boolean }} input
 * @returns {{ all: string } | { specs: string[] }}
 */
export function smokeSpecs({ files, specs, ignore }) {
	const picked = new Set(SMOKE);
	for (const file of files) {
		if (specs.includes(file)) picked.add(file);
		else if (ignore(file) || /\.test\.tsx?$/.test(file)) continue;
		else if (WEB_APP.test(file)) {
			picked.add(GALLERY);
			if (APPROVAL_UI.test(file)) picked.add(APPROVAL);
		} else if (!STARTUP.test(file))
			return { all: `no smoke rule names ${file}` };
	}
	return { specs: [...picked].sort() };
}

/**
 * @typedef {{ smoke?: ReturnType<typeof smokeSpecs> } & ({ all: string } | { areas: string[], specs: string[], runners: Runners })} Shadow
 * @typedef {{ full: Runners, shadow: Shadow }} E2EPlan
 */

/**
 * Every spec on eight area runners, and the shadow plan for a PR's change (`all` for any other event).
 * @param {{ root: string, files: string[], event: string, ignore: (file: string) => boolean }} input
 * @returns {Promise<E2EPlan>}
 */
export async function planE2e({ root, files, event, ignore }) {
	/** @type {Durations} */
	const durations = JSON.parse(
		readFileSync(join(root, DURATIONS_FILE), "utf8"),
	);
	const tags = loadSpecs(root);
	const every = Object.keys(tags);
	const full = bins({ specs: every, tags, durations, runners: FULL_RUNNERS });
	if (event !== "pull_request") return { full, shadow: { all: event } };
	const smoke = smokeSpecs({ files, specs: every, ignore });
	const reach = areasForPaths(files, await loadAll(root), ignore);
	if (reach.all) return { full, shadow: { all: reach.all, smoke } };
	const specs = selectSpecs({ ...reach, tags });
	if (specs.length === every.length)
		return { full, shadow: { all: "the change reaches every spec", smoke } };
	return {
		full,
		shadow: {
			smoke,
			areas: reach.areas,
			specs,
			runners: bins({ specs, tags, durations }),
		},
	};
}
