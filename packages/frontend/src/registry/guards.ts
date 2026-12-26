// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isContractProcedure } from "@orpc/contract";
import { contract } from "@prismalens/contracts";
import {
	fieldAt,
	guard,
	type ManifestEntry,
	stringsIn,
} from "@prismalens/registry";
import { g1, g2, g3, g5, g6 } from "@prismalens/registry/ui";
import ts from "typescript";
import {
	type Area,
	areaTags,
	ownersOf,
	parentOf,
	SPEC,
} from "../../../../scripts/lib/area-ids.mjs";
import { type Part, WAYS } from "./kinds/schema";
import {
	type FactField,
	fingerprint,
	OWED_FILE,
	type OwedRow,
	owedRowProblems,
	parseOwed,
} from "./owed";

const today = () => new Date().toISOString().slice(0, 10);

/** G1: each active condition × each surface its walks visit is covered by a case, a live waiver or climb debt. */
export const matrix = guard(
	"matrix",
	'Tag a test @cond:<id> with @walk:<walk> or @surface:<id>, add a waiver { surface, reason, until }, or during the climb set ci: { debt: "climb" }.',
	(c) => g1(c.manifest, today()),
);

/** G2: an active condition runs on a built simulator that exists; a planned one keeps it parked. */
export const simulated = guard(
	"simulator",
	'Point it at a built simulator in registry/closed/simulator.ts, or set status: "parked" until one is built.',
	(c) => g2(c.manifest),
);

/** G3: every built simulator names the observed fields its stamp records. */
export const stamped = guard(
	"stamp",
	"List the observed fields in the simulator's stamps.",
	(c) => g3(c.manifest),
);

/** G6: an active condition has a stage, so `pnpm sim` can put the app into it. */
export const staged = guard(
	"stage",
	"Give it stage: { run, live }: the command that puts the app into it (may use {url}) and where a person finds it.",
	(c) => g6(c.manifest),
);

/** G5: every condition and lens says who asked, when and in what words; a lens names conditions or a check. */
export const provenance = guard(
	"provenance",
	"Fill said: { date, quote, where } with the words that asked for it; give a lens conditions or a check.",
	(c) => g5(c.manifest, c.kind === "lens" ? "lens" : "condition"),
);

/** Every live entry has a non-empty label (a string, or a function of its object). */
export const labelled = guard(
	"labelled",
	"Give it a label: the words a menu, a tooltip or search shows.",
	(c) =>
		Array.from(c.live(c.kind).values())
			.filter((e) => !(e as { label?: unknown }).label)
			.map((e) => `${c.kind} "${e.id}" has no label`),
);

/** Every action is placed in some surface's menu, so the palette and right-click reach it. */
export const reachable = guard(
	"reachable",
	'Place its id in a surface menu (its *.surface.ts), give a form-run action placement: "form", or delete the action.',
	(c) => {
		const placed = new Set(
			(c.manifest.entries.surface ?? []).flatMap((s) => [
				...stringsIn(fieldAt(s.fields, "menus.context")),
				...stringsIn(fieldAt(s.fields, "menus.more")),
			]),
		);
		return c.entries
			.filter((e) => !placed.has(e.id) && e.fields.placement !== "form")
			.map((e) => `action "${e.id}" is in no surface's menu`);
	},
);

/** Its `states` are literal, include `default` and `phone`, and each names a gallery id. */
export const galleryStates = guard(
	"gallery",
	'Write `states: { default: "<id>", phone: "<id>" }` with ids a design/gallery.*.tsx draws (`<Stage id>` or `data-kit-state`).',
	(c) => {
		const drawn = new Set(c.manifest.gallery);
		return c.entries.flatMap((e) => {
			const states = e.fields.states;
			if (!states || typeof states !== "object" || Array.isArray(states))
				return [`${c.kind} "${e.id}" has no literal states`];
			const s = states as Readonly<Record<string, unknown>>;
			return [
				...["default", "phone"]
					.filter((n) => !(n in s))
					.map((n) => `${c.kind} "${e.id}" has no ${n} state`),
				...Object.entries(s)
					.filter(([, g]) => typeof g !== "string" || !drawn.has(g))
					.map(
						([n, g]) =>
							`${c.kind} "${e.id}" state ${n} names "${String(g)}", which the gallery does not draw`,
					),
			];
		});
	},
);

/** A surface with `parts` answers every way in, and the gallery draws every state (docs/contributing/registry-facts.md). */
export const partsAnswered = guard(
	"parts",
	'Point each state at a gallery case that draws it, and answer each way in; "Nothing" needs its reason: "Nothing: it is a control".',
	(c) => {
		const drawn = new Set(c.manifest.gallery);
		return c.entries.flatMap((e) =>
			Object.entries(
				(e.fields.parts ?? {}) as Readonly<Record<string, Partial<Part>>>,
			).flatMap(([name, p]) => {
				const at = `${c.kind} "${e.id}" part "${name}"`;
				const states = Object.entries(p.states ?? {});
				return [
					...(states.length ? [] : [`${at} has no state`]),
					...states
						.filter(([, g]) => !drawn.has(g))
						.map(
							([s, g]) =>
								`${at} state "${s}" names "${g}", which the gallery does not draw`,
						),
					...WAYS.filter((w) => !p.reach?.[w]).map(
						(w) => `${at} does not say what ${w} does`,
					),
					...WAYS.filter((w) => /^nothing\W*$/i.test(p.reach?.[w] ?? "")).map(
						(w) => `${at} says ${w} does nothing, without why`,
					),
				];
			}),
		);
	},
);

/** Every block is drawn by the kit Block somewhere: `<Block spec={itsExport}>`. */
export const renderedThroughBlock = guard(
	"block",
	"Render it with <Block spec={...} data={...}> from the kit; never draw a block's copy chrome by hand.",
	(c) => {
		const drawn = new Set((c.manifest.uses[c.kind] ?? []).map((u) => u.id));
		return c.entries
			.filter((e) => !drawn.has(e.id))
			.map((e) => `block "${e.id}" is never rendered through the kit Block`);
	},
);

/** Every anchored setting's row draws its words from the registry: `settingOf("id")` on its page. */
export const drawnOnItsPage = guard(
	"drawn",
	'Draw the row from the registry: const s = settingOf("<id>"), then label={s.label}, the sentence and testId={s.anchor}.',
	(c) => {
		const drawn = new Set((c.manifest.uses[c.kind] ?? []).map((u) => u.id));
		return c.entries
			.filter((e) => typeof e.fields.anchor === "string" && !drawn.has(e.id))
			.map(
				(e) =>
					`setting "${e.id}" has an anchor but no row draws it with settingOf`,
			);
	},
);

/** Every id the app renders (`<Surface id>`, `data-surface`) is registered. */
export const rendered = guard(
	"rendered",
	"Declare it with `pnpm new surface <id>`, or render a registered id.",
	(c) => {
		const ids = new Set(c.entries.map((e) => e.id));
		return (c.manifest.uses[c.kind] ?? [])
			.filter((u) => !ids.has(u.id))
			.map(
				(u) =>
					`${c.kind} "${u.id}" is rendered in ${u.file} but not registered`,
			);
	},
);

/** The frontend package root, where an owner's `module` path starts. */
const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel: string) => {
	const f = join(appRoot, rel);
	return existsSync(f) ? readFileSync(f, "utf8") : null;
};
const field = (v: unknown) => (typeof v === "string" ? v : "");

/** A behaviour's owner module exists and exports its name; a component owner's root carries `data-behaviour`. */
export const owned = guard(
	"owned",
	'Point owner at { module: "src/…", export: "<name>" } that exports it; give a component owner root data-behaviour="<id>".',
	(c) =>
		c.entries.flatMap((e) => {
			const module = field(fieldAt(e.fields, "owner.module"));
			const name = field(fieldAt(e.fields, "owner.export"));
			const text = read(module);
			if (text === null)
				return [`behaviour "${e.id}" owner module ${module} does not exist`];
			const exported = new RegExp(
				`export\\s+(?:async\\s+)?(?:function|const|class|let)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`,
			);
			if (!exported.test(text))
				return [`behaviour "${e.id}" owner ${module} does not export ${name}`];
			const component = /\.tsx$/.test(module) && /^[A-Z]/.test(name);
			const drawn = (c.manifest.uses[c.kind] ?? []).some(
				(u) => u.id === e.id && u.file === module,
			);
			return component && !drawn && !text.includes(`data-behaviour="${e.id}"`)
				? [
						`behaviour "${e.id}" owner ${name} is a component whose root has no data-behaviour="${e.id}"`,
					]
				: [];
		}),
);

/** A composite's states are drawn by the gallery; other classes may omit states. */
export const statedIfDrawn = guard(
	"stated",
	'Give a composite states: { default: "<id>", phone: "<id>" } that a design/gallery.*.tsx draws.',
	(c) => {
		const drawn = new Set(c.manifest.gallery);
		return c.entries.flatMap((e) => {
			const s = e.fields.states;
			if (s === undefined)
				return e.fields.class === "composite"
					? [`behaviour "${e.id}" is a composite with no states`]
					: [];
			if (!s || typeof s !== "object" || Array.isArray(s))
				return [`behaviour "${e.id}" has no literal states`];
			const states = s as Readonly<Record<string, unknown>>;
			return [
				...["default", "phone"]
					.filter((n) => !(n in states))
					.map((n) => `behaviour "${e.id}" has no ${n} state`),
				...Object.entries(states)
					.filter(([, g]) => typeof g !== "string" || !drawn.has(g))
					.map(
						([n, g]) =>
							`behaviour "${e.id}" state ${n} names "${String(g)}", which the gallery does not draw`,
					),
			];
		});
	},
);

/** Every row has a test whose title carries `@behaviour:<id>#<row>`, and every such tag names a real row. */
export const contracted = guard(
	"contracted",
	'Write a test titled "… @behaviour:<id>#<row>" for each row (the tag counts only in a test( or it( title), or drop the row.',
	(c) => {
		const tags = (c.manifest.cases ?? []).flatMap((k) =>
			(k.behaviours ?? []).map((t) => ({ tag: t, file: k.file })),
		);
		const have = new Set(tags.map((t) => t.tag));
		const rows = new Map(
			c.entries.map((e) => [
				e.id,
				new Set(stringsIn(fieldAt(e.fields, "rows"))),
			]),
		);
		return [
			...c.entries.flatMap((e) =>
				[...(rows.get(e.id) ?? [])]
					.filter((r) => !have.has(`${e.id}#${r}`))
					.map(
						(r) =>
							`behaviour "${e.id}" row ${r} has no test titled @behaviour:${e.id}#${r}`,
					),
			),
			...tags
				.filter(({ tag }) => {
					const [id = "", row = ""] = tag.split("#");
					return !rows.get(id)?.has(row);
				})
				.map(
					({ tag, file }) =>
						`${file} tags @behaviour:${tag}, which no behaviour registers`,
				),
		];
	},
);

/** The lint a behaviour names is a registry plugin that biome.json loads. */
export const linted = guard(
	"linted",
	"Name a rule whose plugin is biome-plugins/registry/l<n>-*.grit and listed in biome.json, or drop lint.",
	(c) => {
		const dir = join(appRoot, "biome-plugins/registry");
		const plugins = existsSync(dir) ? readdirSync(dir) : [];
		const biome = read("../../biome.json") ?? "";
		return c.entries.flatMap((e) => {
			const rule = field(e.fields.lint).toLowerCase();
			if (!rule) return [];
			const plugin = plugins.find(
				(p) => p.startsWith(`${rule}-`) && p.endsWith(".grit"),
			);
			if (!plugin)
				return [
					`behaviour "${e.id}" names ${rule.toUpperCase()}, which has no plugin`,
				];
			return biome.includes(`biome-plugins/registry/${plugin}`)
				? []
				: [
						`behaviour "${e.id}" names ${rule.toUpperCase()}, whose plugin biome.json does not load`,
					];
		});
	},
);

/** The repository root: an area's roots and its tests are repo-relative. */
const repoRoot = join(appRoot, "../..");
const areasIn = (entries: readonly ManifestEntry[]): Area[] =>
	entries.map((e) => ({
		id: e.id,
		roots: stringsIn(fieldAt(e.fields, "roots")),
	}));
/** Files under a frontend folder, repo-relative, tests left out. */
const sources = (dir: string) =>
	(readdirSync(join(appRoot, dir), { recursive: true }) as string[])
		.map((f) => `packages/frontend/${dir}/${f.split("\\").join("/")}`)
		.filter((f) => /\.[jt]sx?$/.test(f) && !/\.test\.[jt]sx?$/.test(f));
/** Every e2e test file the Linux runners run, with its `@area:` tags. */
const areaSpecs = () =>
	["e2e/journeys", "e2e/features"]
		.flatMap((dir) =>
			readdirSync(join(appRoot, dir)).map(
				(f) => `packages/frontend/${dir}/${f}`,
			),
		)
		.filter((f) => SPEC.test(f))
		.map((f) => ({
			file: f,
			tags: areaTags(readFileSync(join(repoRoot, f), "utf8")),
		}));

/** Every area but a top-level one has its parent registered. */
export const areaParents = guard(
	"area-parent",
	"Register the parent area too: the id without its last /segment.",
	(c) => {
		const ids = new Set(c.entries.map((e) => e.id));
		return c.entries.flatMap((e) => {
			const parent = parentOf(e.id);
			return parent && !ids.has(parent)
				? [`area "${e.id}" has no parent area "${parent}"`]
				: [];
		});
	},
);

/** Every root exists, and every route and every registered surface sits under some area's roots. */
export const areaRoots = guard(
	"area-roots",
	"Point each root at a file or folder that exists, and list the route's or the surface's file, or a folder holding it, in an area's roots.",
	(c) => {
		const areas = areasIn(c.entries);
		const missing = areas.flatMap((a) =>
			a.roots
				.filter((r) => !existsSync(join(repoRoot, r)))
				.map((r) => `area "${a.id}" root ${r} does not exist`),
		);
		const routes = sources("src/routes")
			.filter((f) => ownersOf(f, areas).length === 0)
			.map((f) => `route ${f} is in no area's roots`);
		const surfaces = (c.manifest.entries.surface ?? [])
			.filter(
				(s) => ownersOf(`packages/frontend/${s.file}`, areas).length === 0,
			)
			.map((s) => `surface "${s.id}" (${s.file}) is in no area's roots`);
		return [...missing, ...routes, ...surfaces];
	},
);

/** Every e2e test file names known areas, and every area has a test file in its subtree. */
export const areaCases = guard(
	"area-cases",
	"Tag the test file @area:<id>: a `// @area:<id>` line at the top of a spec, a tag line above a feature's Feature:. Every area needs a test tagged with it or one of its descendants.",
	(c) => {
		const ids = new Set(c.entries.map((e) => e.id));
		const specs = areaSpecs();
		const untagged = specs
			.filter((s) => s.tags.length === 0)
			.map((s) => `${s.file} has no @area: tag`);
		const unknown = specs.flatMap((s) =>
			s.tags
				.filter((t) => !ids.has(t))
				.map((t) => `${s.file} tags @area:${t}, which is no area`),
		);
		const uncovered = [...ids]
			.filter(
				(id) =>
					!specs.some((s) =>
						s.tags.some((t) => t === id || t.startsWith(`${id}/`)),
					),
			)
			.map((id) => `area "${id}" has no test tagged with it or a descendant`);
		return [...untagged, ...unknown, ...uncovered];
	},
);

const owedRowsRead = () => parseOwed(read(OWED_FILE) ?? "");

/** A missing fact fails unless registry.owed.tsv lists the unchanged entry; a row outlives nothing it owes. */
export function owedProblems(
	kind: string,
	entries: readonly ManifestEntry[],
	field: FactField,
	owed: readonly OwedRow[],
): string[] {
	const mine = owed.filter((r) => r.kind === kind && r.fields.has(field));
	const ids = new Set(entries.map((e) => e.id));
	const lacking = entries.flatMap((e) => {
		if (e.fields[field] !== undefined) return [];
		const rows = mine.filter((r) => r.id === e.id);
		if (!rows.length) return [`${kind} "${e.id}" has no ${field}`];
		return rows.some((r) => r.print === fingerprint(e.fields))
			? []
			: [
					`${kind} "${e.id}" has no ${field}; it changed since ${OWED_FILE} listed it, so it owes its facts now`,
				];
	});
	const stale = entries
		.filter(
			(e) => e.fields[field] !== undefined && mine.some((r) => r.id === e.id),
		)
		.map(
			(e) =>
				`${OWED_FILE} still owes ${field} for ${kind} "${e.id}", which has it: remove ${field} from its row`,
		);
	const gone = [
		...new Set(mine.filter((r) => !ids.has(r.id)).map((r) => r.id)),
	].map(
		(id) =>
			`${OWED_FILE} owes facts for ${kind} "${id}", which no longer exists: remove its row`,
	);
	return [...lacking, ...stale, ...gone];
}

/** One guard per fact: present (or owed) and, where it names something, naming something real. */
function factGuard(
	field: FactField,
	fix: string,
	valid: (e: ManifestEntry, c: { kind: string }) => string[],
) {
	return guard(`facts-${field}`, fix, (c) => [
		...owedProblems(c.kind, c.entries, field, owedRowsRead()),
		...c.entries
			.filter((e) => e.fields[field] !== undefined)
			.flatMap((e) => valid(e, c)),
	]);
}

/** `ns.proc`: each segment is a member of the one before, ending on a procedure of the router. */
function contractProblem(path: string): string | null {
	const [ns = "", ...rest] = path.split(".");
	const root = (contract as Record<string, unknown>)[ns];
	if (!root) return "names no contract in the router";
	let at: unknown = root;
	for (const seg of rest)
		at =
			at && typeof at === "object" && !isContractProcedure(at)
				? (at as Record<string, unknown>)[seg]
				: undefined;
	return isContractProcedure(at)
		? null
		: `is not a procedure of the ${ns} contract`;
}
/** The names a module exports, an alias by its exported name. */
function exportedNames(module: string, text: string): Set<string> {
	const names = new Set<string>();
	const file = ts.createSourceFile(module, text, ts.ScriptTarget.Latest);
	for (const s of file.statements) {
		if (
			ts.isExportDeclaration(s) &&
			s.exportClause &&
			ts.isNamedExports(s.exportClause)
		)
			for (const e of s.exportClause.elements) names.add(e.name.text);
		const exported =
			ts.canHaveModifiers(s) &&
			ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
		if (!exported) continue;
		if (ts.isVariableStatement(s))
			for (const d of s.declarationList.declarations)
				if (ts.isIdentifier(d.name)) names.add(d.name.text);
		if (
			(ts.isFunctionDeclaration(s) ||
				ts.isClassDeclaration(s) ||
				ts.isInterfaceDeclaration(s) ||
				ts.isTypeAliasDeclaration(s) ||
				ts.isEnumDeclaration(s)) &&
			s.name
		)
			names.add(s.name.text);
	}
	return names;
}
/** `src/…#name`: the module exists and exports the name. */
function symbolProblem(path: string): string | null {
	const [module = "", name = ""] = path.split("#");
	const text = read(module);
	if (text === null) return `${module} does not exist`;
	return exportedNames(module, text).has(name)
		? null
		: `${module} does not export ${name}`;
}

export const factsData = factGuard(
	"data",
	'Name what it reads: data: ["<contract>.<procedure>"] (e.g. "threads.feed") or ["src/<module>#<export>"] for a hook or a derived model.',
	(e, c) =>
		stringsIn(e.fields.data).flatMap((d) => {
			const problem = d.includes("#") ? symbolProblem(d) : contractProblem(d);
			if (!problem) return [];
			return [
				`${c.kind} "${e.id}" data "${d}"${d.includes("#") ? ":" : ""} ${problem}`,
			];
		}),
);

export const factsWords = factGuard(
	"words",
	"List the words it shows: words: { status: [<statusKind>], marks: [<mark>], conditions: [<condition>] }, or {} when it shows none.",
	() => [],
);

export const factsWhy = factGuard(
	"why",
	'Say why it exists: why: { line: "<one sentence>", issue: <number of the issue that holds the story> }.',
	(e, c) => {
		const issue = fieldAt(e.fields, "why.issue");
		const line = fieldAt(e.fields, "why.line");
		return [
			...(typeof issue === "number" && issue > 0
				? []
				: [
						`${c.kind} "${e.id}" why names issue ${String(issue)}; give the issue that holds the story`,
					]),
			...(typeof line === "string" && /[\r\n]/.test(line)
				? [
						`${c.kind} "${e.id}" why.line holds a line break; say it in one line`,
					]
				: []),
		];
	},
);

const TEST_FILE = /\.(?:test|spec)\.[jt]sx?$|\.feature$/;
export const factsTests = factGuard(
	"tests",
	'Name the test files that assert it: tests: ["src/…/X.test.tsx", "e2e/journeys/….spec.ts"], frontend-relative, or repo-relative from packages/.',
	(e, c) =>
		stringsIn(e.fields.tests).flatMap((t) => {
			if (!TEST_FILE.test(t))
				return [
					`${c.kind} "${e.id}" tests "${t}" is not a test file (*.test.ts[x], *.spec.ts or *.feature)`,
				];
			const exists = t.startsWith("packages/")
				? existsSync(join(repoRoot, t))
				: read(t) !== null;
			return exists ? [] : [`${c.kind} "${e.id}" tests "${t}" does not exist`];
		}),
);

/** The whole owed ledger, once: rows no fact guard would read fail here. */
export const owedRows = guard(
	"facts-owed-rows",
	"Each row of registry.owed.tsv is kind<TAB>id<TAB>fingerprint<TAB>field,field, for a surface, area or block, owing data, words, why or tests.",
	() => owedRowProblems(owedRowsRead()),
);

/** The fact guards every screen kind (surface, area, block) runs. */
export const FACT_GUARDS = [
	factsData,
	factsWords,
	factsWhy,
	factsTests,
] as const;
