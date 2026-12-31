// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The app's areas, read from the registry's `area` kind (#1419), and the two questions other code asks:
//   areasForPaths: which areas a change reaches, or why it reaches all of them;
//   areaOf: which areas a file, a test file or a registered surface belongs to.
// A changed source file reaches every area whose roots hold it or a file that imports it, by
// dependency-cruiser's import graph of the UI and the API.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import { areaTags, CORE, ownersOf, SPEC } from "./area-ids.mjs";

export { CORE, related } from "./area-ids.mjs";

const FRONTEND = "apps/web";
const API = "apps/runtime";
const MANIFEST = `${FRONTEND}/src/registry/registry.manifest.json`;
/** A generated module, by its path or its import specifier: `routeTree.gen.ts`, `./registry.agent.gen.ts`, `@/registry/registry.gen`. */
const generated = (/** @type {string} */ f) => /\.gen(\.ts)?$/.test(f);
/**
 * Wiring, not use: a generated file (the route tree, a registry) imports every entry, and the API's build
 * files import every service. Following either would make every file reach every area; a change to one reaches its own owners.
 */
const wiring = (/** @type {string} */ f) =>
	generated(f) || f.startsWith(`${API}/src/bootstrap/wiring/`);
/** The Prisma client `prisma generate` writes from the schema: gitignored, and it imports no source of ours. */
const PRISMA_CLIENT = `${API}/src/store/generated/`;
const prismaClient = (
	/** @type {string} */ from,
	/** @type {string} */ specifier,
) =>
	posix.join(posix.dirname(from), specifier).startsWith(PRISMA_CLIENT) &&
	specifier.startsWith(".");
/** Test files: they import sources, and no page or request loads them. */
const TEST =
	/\.(test|spec)\.[cm]?[jt]sx?$|^apps\/web\/src\/(test\/|test-setup\.ts$)|^apps\/runtime\/test\//;

/** @typedef {import("./area-ids.mjs").Area} Area */
/** @typedef {{ importers: Map<string, Set<string>>, unresolved: string[] }} Graph */
/**
 * @typedef {{ areas: Area[], specs: Record<string, string[]>, surfaces: Record<string, string>, graph: Graph, harness: Set<string> }} Areas
 * `specs` maps each e2e test file to its `@area:` tags; `surfaces` each surface id to its file, repo-relative;
 * `harness` holds the product sources the browser tests import themselves.
 */

/** The registry's generated manifest, when `pnpm registry gen` has written it; the surfaces come from it. */
function manifest(/** @type {string} */ root) {
	const file = join(root, MANIFEST);
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

/**
 * The registered areas, read from their `define.area({...})` literals as the registry's source collector does,
 * so CI needs no registry build. Throws on a field that is not a literal, or on no area at all.
 * @param {string} root
 * @returns {Area[]}
 */
export function loadAreas(root) {
	// Loaded here: e2e-browser.yml's `selected` job runs without an install and never reads areas.
	/** @type {typeof import("typescript")} */
	const ts = createRequire(import.meta.url)("typescript");
	/** @type {Area[]} */
	const areas = [];
	const files = readdirSync(join(root, FRONTEND, "src"), {
		recursive: true,
		encoding: "utf8",
	})
		.map((f) => f.replaceAll("\\", "/"))
		.filter((f) => f.endsWith(".areas.ts"));
	for (const f of files) {
		const text = readFileSync(join(root, FRONTEND, "src", f), "utf8");
		const source = ts.createSourceFile(f, text, ts.ScriptTarget.Latest);
		const visit = (/** @type {import("typescript").Node} */ node) => {
			if (
				ts.isCallExpression(node) &&
				node.expression.getText(source) === "define.area"
			) {
				const [arg] = node.arguments;
				if (!arg || !ts.isObjectLiteralExpression(arg))
					throw new Error(`${f}: define.area takes an object literal`);
				/** @type {Record<string, import("typescript").Expression>} */
				const fields = {};
				for (const p of arg.properties)
					if (ts.isPropertyAssignment(p))
						fields[p.name.getText(source)] = p.initializer;
				const { id, roots } = fields;
				if (!id || !ts.isStringLiteralLike(id))
					throw new Error(`${f}: an area's id is not a string literal`);
				if (
					!roots ||
					!ts.isArrayLiteralExpression(roots) ||
					!roots.elements.every((e) => ts.isStringLiteralLike(e))
				)
					throw new Error(
						`${f}: area "${id.text}" roots are not string literals`,
					);
				areas.push({
					id: id.text,
					roots: roots.elements.map(
						(e) => /** @type {ts.StringLiteralLike} */ (e).text,
					),
				});
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	if (areas.length === 0) throw new Error("no define.area under apps/web/src");
	return areas.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Every e2e test file the Linux runners run, repo-relative, with its `@area:` tags.
 * @param {string} root
 * @returns {Record<string, string[]>}
 */
export function loadSpecs(root) {
	return Object.fromEntries(
		["e2e/journeys", "e2e/features"]
			.flatMap((dir) =>
				readdirSync(join(root, FRONTEND, dir)).map(
					(f) => `${FRONTEND}/${dir}/${f}`,
				),
			)
			.filter((f) => SPEC.test(f))
			.sort()
			.map((f) => [f, areaTags(readFileSync(join(root, f), "utf8"))]),
	);
}

/**
 * The product sources the browser tests, their helpers and the Playwright config import: a change to one
 * changes the tests, in areas their tags do not name. A built file stands for the source it is built from.
 * @param {string} root
 * @returns {Set<string>}
 */
export function harnessSources(root) {
	const files = readdirSync(join(root, FRONTEND, "e2e"), {
		recursive: true,
		encoding: "utf8",
	})
		.map((f) => `${FRONTEND}/e2e/${f.replaceAll("\\", "/")}`)
		// Vitest runs `*.test.ts`; `bar` and `sim` have configs of their own.
		.filter(
			(f) =>
				/(?<!\.test)\.[mc]?[jt]s$/.test(f) &&
				!/\/(\.|e2e\/(bar|sim)\/)/.test(f),
		);
	/** @type {Set<string>} */
	const found = new Set();
	for (const file of [...files, `${FRONTEND}/playwright.config.ts`]) {
		if (!existsSync(join(root, file))) continue;
		const text = readFileSync(join(root, file), "utf8");
		for (const [, specifier] of text.matchAll(
			/(?:\bfrom|\bimport|\bimport\()\s*["'](\.[^"']+)["']/g,
		)) {
			const path = posix
				.join(posix.dirname(file), String(specifier))
				.replace(/^((?:apps|packages)\/[^/]+)\/dist\/(?:src\/)?/, "$1/src/");
			if (!/^(apps|packages)\/[^/]+\/src\//.test(path)) continue;
			const stem = path.replace(/\.[mc]?[jt]sx?$/, "");
			for (const at of [path, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`])
				if (/\.\w+$/.test(at) && existsSync(join(root, at))) found.add(at);
		}
	}
	return found;
}

/** The workspace packages with sources: `packages/<name>`. */
const WORKSPACE = "packages";

/**
 * Each workspace package's import specifiers, by its `exports`, mapped to the source file its build comes
 * from (`./dist/x.js` to `src/x.ts`), so the graph runs through packages without a build. Exact matches only.
 * @param {string} root
 * @returns {{ alias: Record<string, string>, packages: string[] }}
 */
export function workspaceSources(root) {
	/** @type {Record<string, string>} */
	const alias = {};
	const packages = readdirSync(join(root, WORKSPACE))
		.map((d) => `${WORKSPACE}/${d}`)
		.filter(
			(d) =>
				existsSync(join(root, d, "src")) &&
				existsSync(join(root, d, "package.json")),
		);
	for (const dir of packages) {
		const pkg = JSON.parse(
			readFileSync(join(root, dir, "package.json"), "utf8"),
		);
		const exported =
			typeof pkg.exports === "object" && pkg.exports
				? pkg.exports
				: { ".": pkg.exports ?? pkg.main };
		/** @type {string[]} */
		const generated = [];
		for (const [key, value] of Object.entries(exported)) {
			const target =
				typeof value === "string"
					? value
					: (value?.import ?? value?.default ?? value?.require);
			if (typeof target !== "string") continue;
			const rest = target
				.replace(/^\.\//, "")
				.replace(/^dist\//, "")
				.replace(/\.m?[jt]sx?$/, "");
			const source = [rest, `src/${rest}`]
				.flatMap((r) => [".ts", ".tsx", ".mts"].map((e) => `${dir}/${r}${e}`))
				.find((f) => existsSync(join(root, f)));
			const name = `${pkg.name}${key === "." ? "" : key.slice(1)}$`;
			// A `*` export names every source module under its folder.
			if (key.includes("*")) {
				const from = `${dir}/src/${rest.split("*")[0]}`;
				for (const f of readdirSync(join(root, from), { recursive: true })) {
					const stem = /^(.*)(?<!\.test|\.d)\.tsx?$/.exec(
						String(f).replaceAll("\\", "/"),
					)?.[1];
					if (stem)
						alias[`${pkg.name}${key.slice(1).replace("*", stem)}$`] = join(
							root,
							from,
							String(f),
						);
				}
				continue;
			}
			if (source) alias[name] = join(root, source);
			else generated.push(name);
		}
		// A build output with no source of its own (contract.min.json) is made from the package's entry.
		for (const name of generated)
			if (alias[`${pkg.name}$`]) alias[name] = alias[`${pkg.name}$`];
	}
	return { alias, packages };
}

/**
 * Who imports each source file of the UI, the API and the workspace packages, by dependency-cruiser over each
 * package's own tsconfig. A workspace import resolves to its source (`workspaceSources`); one that does not
 * resolve leaves the graph incomplete.
 * @param {string} root
 * @returns {Promise<Graph>}
 */
export async function dependencyGraph(root) {
	const { cruise } = await import("dependency-cruiser");
	const { default: extractTSConfig } = await import(
		"dependency-cruiser/config-utl/extract-ts-config"
	);
	const { alias, packages } = workspaceSources(root);
	/** @type {Map<string, Set<string>>} */
	const importers = new Map();
	/** @type {string[]} */
	const unresolved = [];
	for (const pkg of [FRONTEND, API, ...packages]) {
		const tsconfig = join(root, pkg, "tsconfig.json");
		const result = await cruise(
			[`${pkg}/src`],
			{
				baseDir: root,
				// Each package is read once, from its own run; an edge into another still records its target.
				doNotFollow: { path: [`^(?!${pkg}/src/)`] },
				exclude: { path: TEST.source },
				tsPreCompilationDeps: true,
				...(existsSync(tsconfig) ? { tsConfig: { fileName: tsconfig } } : {}),
			},
			{ extensions: [".ts", ".tsx", ".js", ".mjs", ".json", ".css"], alias },
			existsSync(tsconfig) ? { tsConfig: extractTSConfig(tsconfig) } : {},
		);
		if (typeof result.output === "string")
			throw new Error("dependency-cruiser returned text");
		for (const m of result.output.modules) {
			if (!m.source.startsWith(`${pkg}/src/`)) continue;
			if (!importers.has(m.source)) importers.set(m.source, new Set());
			for (const d of m.dependencies) {
				// A generated file absent before its build is wiring, which the walk never follows anyway; the
				// Prisma client leads to no source, and its schema is outside the graph.
				if (
					d.couldNotResolve &&
					/^(\.|@\/|@prismalens\/)/.test(d.module) &&
					!generated(d.module) &&
					!prismaClient(m.source, d.module)
				)
					unresolved.push(`${m.source} imports ${d.module}`);
				if (!/^(apps|packages)\//.test(d.resolved)) continue;
				if (!importers.has(d.resolved)) importers.set(d.resolved, new Set());
				importers.get(d.resolved)?.add(m.source);
			}
		}
	}
	return { importers, unresolved };
}

/**
 * Everything the areas queries read, from the working tree at `root`.
 * @param {string} root
 * @returns {Promise<Areas>}
 */
export async function loadAll(root) {
	/** @type {{ id: string, file: string }[]} */
	const surfaces = manifest(root).entries?.surface ?? [];
	return {
		areas: loadAreas(root),
		specs: loadSpecs(root),
		surfaces: Object.fromEntries(
			surfaces.map((s) => [s.id, `${FRONTEND}/${s.file}`]),
		),
		graph: await dependencyGraph(root),
		harness: harnessSources(root),
	};
}

/** `file` and every file that imports it, directly or not, stopping at the aggregate wiring. */
function importersOf(/** @type {string} */ file, /** @type {Graph} */ graph) {
	const seen = new Set([file]);
	const queue = [file];
	for (let at = queue.shift(); at !== undefined; at = queue.shift())
		for (const from of graph.importers.get(at) ?? [])
			if (!seen.has(from) && !wiring(from)) {
				seen.add(from);
				queue.push(from);
			}
	return seen;
}

/**
 * @typedef {{ areas: string[], specs: string[], all: string | null }} Reach
 * The areas a change reaches and the test files it changes; `all` names the first path that reaches every area,
 * and then the lists are empty.
 */

/**
 * Which areas a change's paths reach. A path a test or doc alone holds reaches none; `ignore` names more
 * such paths (CI's path rules). Anything this cannot place reaches every area.
 * @param {string[]} paths repo-relative, both names of a rename
 * @param {Pick<Areas, "areas" | "graph"> & { harness?: Set<string> }} ctx
 * @param {(path: string) => boolean} [ignore]
 * @returns {Reach}
 */
export function areasForPaths(
	paths,
	{ areas, graph, harness = new Set() },
	ignore = () => false,
) {
	/** @type {Set<string>} */
	const reached = new Set();
	/** @type {string[]} */
	const specs = [];
	const all = (/** @type {string} */ why) => ({
		areas: [],
		specs: [],
		all: why,
	});
	// A missing edge could hide any importer, so an incomplete graph places nothing.
	if (graph.unresolved.length > 0)
		return all(
			`the import graph is incomplete: ${graph.unresolved[0]} does not resolve`,
		);
	for (const p of paths) {
		if (ignore(p) || p.endsWith(".md")) continue;
		if (SPEC.test(p)) {
			specs.push(p);
			continue;
		}
		if (TEST.test(p)) continue;
		if (p.startsWith(`${FRONTEND}/e2e/`)) return all(`${p} is e2e support`);
		if (!/^(apps\/[^/]+|packages\/(@prismalens\/)?[^/]+)\/src\//.test(p))
			return all(`${p} is in no area's sources`);
		const reaching = [...importersOf(p, graph)];
		const tested = reaching.find((f) => harness.has(f));
		if (tested)
			return all(`${p} reaches ${tested}, which the e2e tests import`);
		const owners = new Set(reaching.flatMap((f) => ownersOf(f, areas)));
		if (owners.has(CORE)) return all(`${p} reaches ${CORE}`);
		if (owners.size === 0)
			return all(`${p} is in no area and no area imports it`);
		for (const a of owners) reached.add(a);
	}
	return { areas: [...reached].sort(), specs, all: null };
}

/**
 * The areas a path belongs to: a test file's `@area:` tags, a registered surface's (`surface:<id>`) owners,
 * or a source file's owners, the areas whose roots hold it. Empty when none does.
 * @param {string} path repo-relative, or `surface:<id>`
 * @param {Pick<Areas, "areas" | "specs" | "surfaces">} ctx
 * @returns {string[]}
 */
export function areaOf(path, { areas, specs, surfaces }) {
	if (path.startsWith("surface:")) {
		const file = surfaces[path.slice("surface:".length)];
		return file ? ownersOf(file, areas) : [];
	}
	if (specs[path]) return specs[path];
	return ownersOf(path, areas);
}
