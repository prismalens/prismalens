// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Which Linux e2e specs a PR's change reaches, and how they pack onto runners (scripts/ci-plan.mjs).
// An area is a route section: the first segment of a URL the app serves. A test's areas are the sections it
// visited on a full run, recorded in packages/frontend/e2e/areas.json; a changed file's areas are the sections
// of the routes that import it. Anything this cannot place selects every spec.
import { globSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

export { urlSection } from "./url-section.mjs";

const FRONTEND = "packages/frontend";
const SRC = `${FRONTEND}/src`;
const ROUTES = `${SRC}/routes/`;
/** Imports every route; following it would make every file reach every section. */
const ROUTE_TREE = `${SRC}/routeTree.gen.ts`;
/** Entry files outside the routes: what they reach, every page loads. */
const ENTRIES = new Set([`${SRC}/router.tsx`, `${SRC}/client.tsx`]);
const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST =
	/\.test\.[cm]?[jt]sx?$|^packages\/frontend\/src\/(test\/|test-setup\.ts$)/;
/** The basic journeys run in every e2e job (their own step), so they are no runner's spec. */
const BASIC = "e2e/journeys/basic-journeys.spec.ts";

/**
 * The section a route file serves, from its path under `src/routes`; null for the root and pathless layouts.
 * @param {string} file
 */
export function routeSection(file) {
	for (const part of file.replace(SOURCE, "").split("/"))
		if (!part.startsWith("_")) return part.split(".")[0].replaceAll("[_]", "_");
	return null;
}

const slash = (/** @type {string} */ p) => p.replaceAll("\\", "/");

/** The file an import specifier names, if it is one of `files`. */
function resolve(
	/** @type {Set<string>} */ files,
	/** @type {string} */ from,
	/** @type {string} */ spec,
) {
	const bare = spec.split("?")[0];
	let base;
	if (bare.startsWith("@/")) base = `${SRC}/${bare.slice(2)}`;
	else if (bare.startsWith(".")) base = slash(join(dirname(from), bare));
	else return undefined;
	const stem = base.replace(/\.[cm]?js$/, "");
	return [
		base,
		...[".ts", ".tsx", ".js", ".mjs"].map((e) => stem + e),
		...["/index.ts", "/index.tsx"].map((e) => base + e),
	].find((c) => files.has(c));
}

/** The string patterns of every `import.meta.glob(...)` call in a source file. */
function globPatterns(/** @type {string} */ file, /** @type {string} */ text) {
	/** @type {string[]} */
	const found = [];
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
	const visit = (/** @type {ts.Node} */ node) => {
		if (
			ts.isCallExpression(node) &&
			node.expression.getText(source).replace(/<.*$/s, "") ===
				"import.meta.glob"
		) {
			const [first] = node.arguments;
			const items =
				first && ts.isArrayLiteralExpression(first) ? first.elements : [first];
			for (const item of items)
				if (item && ts.isStringLiteralLike(item)) found.push(item.text);
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/**
 * The frontend's source files and who imports each, by static import, dynamic import or `import.meta.glob`.
 * Test files are left out: they import sources but no page loads them.
 * @param {string} root the repository root
 */
export function frontendGraph(root) {
	const files = new Set(
		readdirSync(join(root, SRC), { recursive: true, encoding: "utf8" })
			.map((f) => `${SRC}/${slash(f)}`)
			.filter((f) => !TEST.test(f) && statSync(join(root, f)).isFile()),
	);
	/** @type {Map<string, Set<string>>} */
	const importers = new Map();
	const edge = (/** @type {string} */ from, /** @type {string} */ to) => {
		if (to === from) return;
		if (!importers.has(to)) importers.set(to, new Set());
		importers.get(to)?.add(from);
	};
	for (const file of files) {
		if (!SOURCE.test(file)) continue;
		const text = readFileSync(join(root, file), "utf8");
		for (const { fileName } of ts.preProcessFile(text, true, true)
			.importedFiles) {
			const to = resolve(files, file, fileName);
			if (to) edge(file, to);
		}
		if (!text.includes("import.meta.glob")) continue;
		for (const pattern of globPatterns(file, text)) {
			// A negated pattern only narrows a glob; following the wider one costs runs, never misses.
			if (pattern.startsWith("!")) continue;
			for (const hit of globSync(slash(join(dirname(file), pattern)), {
				cwd: root,
			}))
				if (files.has(slash(hit))) edge(file, slash(hit));
		}
	}
	return { files, importers };
}

/**
 * The sections whose routes reach `file`, or "all" when the root layout, an entry file or nothing reaches it.
 * @param {string} file
 * @param {ReturnType<typeof frontendGraph>} graph
 * @returns {string[] | "all"}
 */
export function areasOf(file, { files, importers }) {
	if (!files.has(file)) return "all";
	/** @type {Set<string>} */
	const sections = new Set();
	const seen = new Set([file]);
	const queue = [file];
	for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
		if (ENTRIES.has(at)) return "all";
		if (at.startsWith(ROUTES)) {
			const section = routeSection(at.slice(ROUTES.length));
			if (section === null) return "all";
			sections.add(section);
		}
		for (const from of importers.get(at) ?? [])
			if (from !== ROUTE_TREE && !seen.has(from)) {
				seen.add(from);
				queue.push(from);
			}
	}
	return sections.size > 0 ? [...sections].sort() : "all";
}

/**
 * @typedef {{ areas: string[], specs: string[], all: string | null }} Selection
 * `all` names the first path that selects every spec; then `areas` and `specs` are empty.
 */

/**
 * What a change's paths select: route sections, changed specs, or every spec.
 * `e2eFree` says a path outside the packages runs no e2e (ci-plan.mjs's path rules).
 * @param {string[]} files
 * @param {{ areasOf: (file: string) => string[] | "all", e2eFree: (file: string) => boolean }} rules
 * @returns {Selection}
 */
export function classify(files, rules) {
	/** @type {Set<string>} */
	const areas = new Set();
	/** @type {string[]} */
	const specs = [];
	const all = (/** @type {string} */ why) => ({
		areas: [],
		specs: [],
		all: why,
	});
	for (const f of files) {
		if (rules.e2eFree(f) || f.endsWith(".md")) continue;
		if (f.startsWith(`${FRONTEND}/`)) {
			if (TEST.test(f)) continue;
			const local = f.slice(FRONTEND.length + 1);
			if (
				/^e2e\/(journeys\/[^/]+\.spec\.ts|features\/[^/]+\.feature)$/.test(
					local,
				)
			) {
				specs.push(local);
				continue;
			}
			if (local.startsWith("e2e/")) return all(`${f} is e2e support`);
			if (!local.startsWith("src/")) return all(`${f} is on no area rule`);
			const reached = rules.areasOf(f);
			if (reached === "all") return all(`${f} reaches every route section`);
			for (const a of reached) areas.add(a);
			continue;
		}
		if (f.startsWith("packages/api/")) {
			if (/\.spec\.ts$|^packages\/api\/test\//.test(f)) continue;
			return all(`${f} is api source`);
		}
		return all(`${f} is on no area rule`);
	}
	return { areas: [...areas].sort(), specs, all: null };
}

/**
 * @typedef {{ basicSeconds: number, specs: Record<string, { areas: string[], seconds: number }> }} AreaMap
 * `seconds` sums a spec's test durations on one worker; `basicSeconds` is the basic journeys' wall time.
 */

/** Every spec file the main Linux runners run, relative to packages/frontend. */
export function specUniverse(/** @type {string} */ root) {
	const list = (/** @type {string} */ dir, /** @type {RegExp} */ match) =>
		readdirSync(join(root, FRONTEND, dir))
			.filter((f) => match.test(f))
			.map((f) => `${dir}/${f}`);
	return [
		...list("e2e/journeys", /\.spec\.ts$/),
		...list("e2e/features", /\.feature$/),
	]
		.filter((s) => s !== BASIC)
		.sort();
}

/**
 * The specs to run: the changed ones, those visiting a selected section, and those the map
 * cannot place (new, or visiting no section), which run on every change.
 * @param {{ areas: string[], specs: string[], map: AreaMap, universe: string[] }} input
 */
export function selectSpecs({ areas, specs, map, universe }) {
	const wanted = new Set(areas);
	return universe.filter((s) => {
		const known = map.specs[s];
		return (
			specs.includes(s) ||
			!known ||
			known.areas.length === 0 ||
			known.areas.some((a) => wanted.has(a))
		);
	});
}

/**
 * Packs `specs` onto runners by measured time, longest first onto the least loaded, and splits the
 * basic journeys evenly across them. Returns e2e-browser.yml's `linux` legs and each runner's specs.
 * @param {{ specs: string[], map: AreaMap, workers: number, target: number }} input
 * `workers` runs a runner's specs in parallel; `target` is the seconds of tests a runner should take.
 */
export function bins({ specs, map, workers, target }) {
	const measured = Object.values(map.specs)
		.map((s) => s.seconds)
		.sort((a, b) => a - b);
	const median = measured[Math.floor(measured.length / 2)] ?? 0;
	const wall = (/** @type {string} */ s) =>
		(map.specs[s]?.seconds ?? median) / workers;
	const total = specs.reduce((n, s) => n + wall(s), map.basicSeconds);
	const k = Math.min(8, Math.max(1, Math.ceil(total / target)));
	const loads = Array.from({ length: k }, () => map.basicSeconds / k);
	/** @type {string[][]} */
	const held = Array.from({ length: k }, () => []);
	const order = [...specs].sort(
		(a, b) => wall(b) - wall(a) || a.localeCompare(b),
	);
	for (const s of order) {
		const i = loads.indexOf(Math.min(...loads));
		loads[i] += wall(s);
		held[i].push(s);
	}
	const name = (/** @type {string[]} */ list) => {
		const areas = [
			...new Set(list.flatMap((s) => map.specs[s]?.areas ?? [])),
		].sort();
		if (list.length === 0) return "basic journeys";
		if (areas.length === 0) return "core";
		return areas.length > 3
			? `${areas.slice(0, 3).join(", ")} +${areas.length - 3}`
			: areas.join(", ");
	};
	return {
		linux: [...held.map((_, i) => i + 1), "reset-1", "reset-2"],
		bins: Object.fromEntries(
			held.map((list, i) => [
				i + 1,
				{
					name: name(list),
					specs: [...list].sort().join(" "),
					basic: `${i + 1}/${k}`,
				},
			]),
		),
	};
}

/** The map's key for a spec a Playwright report names, relative to the config's testDir. */
function specId(/** @type {string} */ file) {
	const feature = file.match(/(?:^|\/)features\/([^/]+)\.feature\.spec\.js$/);
	if (feature) return `e2e/features/${feature[1]}.feature`;
	return /^journeys\/[^/]+\.spec\.ts$/.test(file) ? `e2e/${file}` : undefined;
}

/** Every test in a Playwright json report, with the file of the spec that holds it. */
function* tests(/** @type {any} */ suite) {
	for (const spec of suite.specs ?? [])
		for (const t of spec.tests ?? [])
			yield { file: spec.file ?? suite.file, test: t };
	for (const child of suite.suites ?? []) yield* tests(child);
}

/**
 * The area map from a full run's json reports: the main projects' and the basic journeys' (two workers).
 * A test's areas are its `area` annotations (e2e/steps/fixtures.ts); its time is its first attempt's.
 * @param {any[]} main
 * @param {any[]} basic
 * @returns {AreaMap}
 */
export function recordMap(main, basic) {
	/** @type {Record<string, { areas: Set<string>, ms: number }>} */
	const found = {};
	for (const report of main)
		for (const { file, test } of tests(report)) {
			const id = specId(file);
			if (!id || id === BASIC) continue;
			found[id] ??= { areas: new Set(), ms: 0 };
			for (const a of [
				...(test.annotations ?? []),
				...(test.results ?? []).flatMap(
					(/** @type {any} */ r) => r.annotations ?? [],
				),
			])
				if (a.type === "area" && a.description)
					found[id].areas.add(a.description);
			found[id].ms += test.results?.[0]?.duration ?? 0;
		}
	let basicMs = 0;
	for (const report of basic)
		for (const { test } of tests(report))
			basicMs += test.results?.[0]?.duration ?? 0;
	return {
		basicSeconds: Math.round(basicMs / 1000 / 2),
		specs: Object.fromEntries(
			Object.keys(found)
				.sort()
				.map((id) => [
					id,
					{
						areas: [...found[id].areas].sort(),
						seconds: Math.round(found[id].ms / 1000),
					},
				]),
		),
	};
}

/** The recorded map; scripts/e2e-areas.mjs writes it from a full run's reports. */
export const MAP_FILE = `${FRONTEND}/e2e/areas.json`;
/** A Linux runner's Playwright workers, and the seconds of tests one should take: eight such hold every spec. */
const WORKERS = 4;
const TARGET = 320;

/**
 * The Linux runners a PR's change needs, or why it needs every spec.
 * @param {{ root: string, files: string[], e2eFree: (file: string) => boolean }} input
 * @returns {{ all: string } | (Selection & ReturnType<typeof bins>)}
 */
export function planE2e({ root, files, e2eFree }) {
	/** @type {ReturnType<typeof frontendGraph> | undefined} */
	let graph;
	const selection = classify(files, {
		areasOf: (f) => {
			graph ??= frontendGraph(root);
			return areasOf(f, graph);
		},
		e2eFree,
	});
	if (selection.all) return { all: selection.all };
	/** @type {AreaMap} */
	let map;
	try {
		map = JSON.parse(readFileSync(join(root, MAP_FILE), "utf8"));
		if (typeof map.basicSeconds !== "number" || typeof map.specs !== "object")
			throw new Error("no basicSeconds or specs");
	} catch (error) {
		return { all: `${MAP_FILE} is unreadable: ${error}` };
	}
	const universe = specUniverse(root);
	const specs = selectSpecs({ ...selection, map, universe });
	if (specs.length === universe.length)
		return { all: "the change reaches every spec" };
	return {
		...selection,
		...bins({ specs, map, workers: WORKERS, target: TARGET }),
	};
}
