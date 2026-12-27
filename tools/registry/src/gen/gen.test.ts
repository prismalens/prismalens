// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import { scopeOf } from "./extract.ts";
import {
	generate,
	type KindSource,
	literal,
	readEntries,
	readGallery,
	readKinds,
	readUses,
} from "./index.ts";
import {
	readCaseTags,
	readClosed,
	readForbidden,
	readObjects,
} from "./extract.ts";

const KIND = `import { defineKind } from "@prismalens/wire/registry";
export const widget = defineKind({
	name: "widget",
	suffix: ".widgets.ts",
	about: "A test widget.",
	schema,
	refs: { "menu.items": "action" },
	guards: [labelled, ns.reachable],
	define: defineWidget,
	aliases: ["defineWidget"],
	uses: { components: ["Widget"], attribute: "data-widget" },
});`;

const widget: KindSource = {
	name: "widget",
	file: "k.ts",
	suffix: ".widgets.ts",
	about: "",
	refs: {},
	guards: ["labelled"],
	aliases: ["defineWidget"],
	keywords: [],
	uses: { components: ["Widget"], attribute: "data-widget" },
};

const lastExpression = (src: string) => {
	const sf = ts.createSourceFile("x.ts", src, ts.ScriptTarget.Latest, true);
	const last = sf.statements.at(-1) as ts.ExpressionStatement;
	return { sf, e: last.expression };
};

describe("the extractor", () => {
	it("reads a kind's literal fields and its guard names", () => {
		const problems: string[] = [];
		expect(readKinds("k.ts", KIND, problems)).toEqual([
			{
				name: "widget",
				file: "k.ts",
				suffix: ".widgets.ts",
				about: "A test widget.",
				refs: { "menu.items": "action" },
				aliases: ["defineWidget"],
				keywords: [],
				guards: ["labelled", "reachable"],
				uses: { components: ["Widget"], attribute: "data-widget" },
			},
		]);
		expect(problems).toEqual([]);
	});

	it("keeps the reason a kind may have no entries", () => {
		const problems: string[] = [];
		const src =
			"defineKind({ name: 'n', suffix: '.x.ts', about: 'a', mayBeEmpty: 'The last one leaves.' });";
		expect(readKinds("k.ts", src, problems).map((k) => k.mayBeEmpty)).toEqual([
			"The last one leaves.",
		]);
		expect(problems).toEqual([]);
	});

	it("refuses a kind whose name is computed", () => {
		const problems: string[] = [];
		const src = "defineKind({ name: N, suffix: '.x.ts', about: 'a' });";
		expect(readKinds("k.ts", src, problems)).toEqual([]);
		expect(problems).toEqual([
			"k.ts:1: a kind's name, suffix and about must be string literals",
		]);
	});

	it("resolves same-file consts and spreads, and drops computed parts", () => {
		const { sf, e } = lastExpression(
			`const A = ["a", "b"] as const; const O = { x: 1 };
({ list: [...A, "c"], o: { ...O, y: -2, z: null, t: true }, f: () => 1, bad: [g()], ref: A });`,
		);
		expect(literal(e, scopeOf(sf))).toEqual({
			list: ["a", "b", "c"],
			o: { x: 1, y: -2, z: null, t: true },
			ref: ["a", "b"],
		});
	});

	it("reads exported entries by define.<kind> and by alias, with their literal fields", () => {
		const problems: string[] = [];
		const src = `const ITEMS = ["a.one"] as const;
export const one = define.widget({ id: "w.one", label: "One", menu: { items: ITEMS }, run: () => {} });
export const two = defineWidget({ id: \`w.two\`, label: "Two" });`;
		expect(readEntries("a.widgets.ts", src, [widget], problems)).toEqual([
			{
				kind: "widget",
				entry: {
					id: "w.one",
					file: "a.widgets.ts",
					export: "one",
					fields: { id: "w.one", label: "One", menu: { items: ["a.one"] } },
				},
			},
			{
				kind: "widget",
				entry: {
					id: "w.two",
					file: "a.widgets.ts",
					export: "two",
					fields: { id: "w.two", label: "Two" },
				},
			},
		]);
		expect(problems).toEqual([]);
	});

	it("names every definition the collector could not read", () => {
		const problems: string[] = [];
		const src = `const ID = "w.x";
export const a = define.widget({ id: ID });
const b = define.widget({ id: "w.b" });
export const c = define.gadget({ id: "g.c" });
export const d = [define.widget({ id: "w.d" })];`;
		expect(readEntries("a.widgets.ts", src, [widget], problems)).toEqual([]);
		expect(problems).toEqual([
			"a.widgets.ts:2: a widget's id must be a string literal",
			"a.widgets.ts:3: export b; the collector reads exports only",
			"a.widgets.ts:4: define.gadget names no registered kind",
			"a.widgets.ts:5: bind each definition to an exported const at the top of the file",
		]);
	});

	it("refuses a definition outside its kind's suffix", () => {
		const problems: string[] = [];
		const src = `export const a = define.widget({ id: "w.a" });`;
		readEntries("a.ts", src, [widget], problems);
		expect(problems).toEqual([
			"a.ts:1: a widget is defined only in a .widgets.ts file",
		]);
	});

	it("reads gallery ids from stages, data-kit-state and { id, title } sections", () => {
		const src = `export const S = [{ id: "sec-a", title: "A" }, { id: "no-title" }];
export const G = () => <><Stage id="stage-a" caption="x" /><div data-kit-state={"state-a"} /><Stage id={dynamic} /></>;`;
		expect(readGallery("g.tsx", src).sort()).toEqual([
			"sec-a",
			"stage-a",
			"state-a",
		]);
	});

	it("reads where a kind's ids render, by component and by attribute", () => {
		const src = `export const V = () => <><Widget id="w.one" /><div data-widget="w.two" /><Widget id={x} /><Other id="no" /></>;`;
		expect(readUses("v.tsx", src, [widget])).toEqual([
			{ kind: "widget", use: { id: "w.one", file: "v.tsx" } },
			{ kind: "widget", use: { id: "w.two", file: "v.tsx" } },
		]);
	});
});

describe("generate", () => {
	let root = "";
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});
	const put = (f: string, text: string) => {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), text);
	};
	const cfg = () => ({
		root,
		src: "src",
		kinds: "src/registry/kinds",
		out: "src/registry",
		gallery: "src/design",
	});

	it("writes the id unions, ref types and glob, then reports nothing stale", () => {
		root = mkdtempSync(join(tmpdir(), "registry-gen-"));
		put(
			"src/registry/kinds/widget.ts",
			KIND.replace('"menu.items": "action"', '"menu.items": "widget"'),
		);
		put(
			"src/a/b.widgets.ts",
			`export const b = define.widget({ id: "w.b", label: "B" });\nexport const a = define.widget({ id: "w.a", label: "A" });`,
		);
		put("src/design/gallery.tsx", `export const G = () => <Stage id="g-one" />;`);
		put("src/a/view.tsx", `export const V = () => <Widget id="w.a" />;`);
		const first = generate(cfg());
		expect(first.problems).toEqual([]);
		expect(first.manifest.gallery).toEqual(["g-one"]);
		expect(first.manifest.uses).toEqual({
			widget: [{ id: "w.a", file: "src/a/view.tsx" }],
		});
		expect(first.manifest.entries.widget?.map((e) => e.id)).toEqual([
			"w.a",
			"w.b",
		]);
		const types = readFileSync(join(root, "src/registry/registry.gen.ts"), "utf8");
		expect(types).toContain('export type WidgetId =\n\t| "w.a"\n\t| "w.b";');
		expect(types).toContain('\twidget: { "menu.items": WidgetId; };');
		expect(types).toContain('\t\t"../**/*.widgets.ts",');
	});
});

describe("closed sets and cases", () => {
	it("reads a closed set's literal views by member, through same-file consts", () => {
		const problems: string[] = [];
		const src = `const IDS = ["a", "b"] as const;
const B = { title: "Bee", tags: ["x"] };
export const s = defineClosed("walk", IDS, { a: { title: "A" }, b: B } satisfies Record<string, unknown>);`;
		expect(readClosed("w.ts", src, problems)).toEqual([
			{ name: "walk", file: "w.ts", views: { a: { title: "A" }, b: { title: "Bee", tags: ["x"] } } },
		]);
		expect(problems).toEqual([]);
	});

	it("refuses a closed set with neither a same-file record nor a literal members list", () => {
		const problems: string[] = [];
		expect(readClosed("w.ts", 'defineClosed("walk", IDS, build());', problems)).toEqual([]);
		expect(problems).toEqual([
			"w.ts:1: a closed set needs a literal name, and its views as a record in the same file or its members as a literal list",
		]);
	});

	it("takes members from a literal list when the views come from another module", () => {
		const problems: string[] = [];
		const src = 'export const r = defineClosed("stopReason", ["crashed", "interrupted"] as const satisfies readonly Reason[], STOP_REASONS);';
		expect(readClosed("r.ts", src, problems)).toEqual([
			{ name: "stopReason", file: "r.ts", views: { crashed: {}, interrupted: {} } },
		]);
	});

	it("reads a record's call views and scalar values, through a same-file const", () => {
		const problems: string[] = [];
		const src = `const MARKS = { status: defineMark({ id: "status", label: "Status", icon: Dot }), agent: { label: "Agent" } };
const KIND = { lookup: "knowledge", file: "read" };
export const m = defineClosed("mark", Object.keys(MARKS) as MarkId[], MARKS);
export const k = defineClosed("toolView", Object.keys(KIND) as ToolKind[], KIND);`;
		expect(readClosed("m.ts", src, problems)).toEqual([
			{ name: "mark", file: "m.ts", views: { status: { id: "status", label: "Status" }, agent: { label: "Agent" } } },
			{ name: "toolView", file: "m.ts", views: { lookup: { value: "knowledge" }, file: { value: "read" } } },
		]);
		expect(problems).toEqual([]);
	});

	it("reads a test's coverage tags, deduplicated and sorted", () => {
		expect(
			readCaseTags('test("x", { tag: ["@cond:net.slow-link", "@walk:attach", "@cond:huge.diff"] }); // @surface:thread.row @cond:net.slow-link'),
		).toEqual({ conditions: ["huge.diff", "net.slow-link"], walks: ["attach"], surfaces: ["thread.row"] });
	});
});

describe("generate, with closed sets and cases", () => {
	let root = "";
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});
	const put = (f: string, text: string) => {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), text);
	};

	it("marks whether each simulator path exists, collects tagged cases, and flags a define call outside its suffix", () => {
		root = mkdtempSync(join(tmpdir(), "registry-gen-"));
		put("src/registry/kinds/widget.ts", KIND);
		put("src/a/b.widgets.ts", 'export const b = define.widget({ id: "w.b", label: "B" });');
		put("src/a/stray.ts", 'export const s = define.widget({ id: "w.s" });');
		put("src/registry/closed/sim.ts", 'defineClosed("simulator", ["x", "y"], { x: { path: "tools/x.mjs" }, y: { path: "tools/y.mjs" } });');
		put("tools/x.mjs", "");
		put("e2e/slow.spec.ts", 'test("slow", { tag: ["@cond:net.slow", "@walk:attach"] }, () => {});');
		put("e2e/plain.spec.ts", 'test("plain", () => {});');
		const { manifest, problems } = generate(
			{ root, src: "src", kinds: "src/registry/kinds", out: "src/registry", gallery: "src/design", closed: "src/registry/closed", repo: ".", cases: ["e2e"], climb: true },
		);
		expect(problems).toEqual(["src/a/stray.ts:1: a widget is defined only in a .widgets.ts file"]);
		expect(manifest.closed).toEqual({
			simulator: {
				file: "src/registry/closed/sim.ts",
				members: { x: { path: "tools/x.mjs", pathExists: true }, y: { path: "tools/y.mjs", pathExists: false } },
			},
		});
		expect(manifest.cases).toEqual([
			{ file: "e2e/slow.spec.ts", conditions: ["net.slow"], walks: ["attach"], surfaces: [] },
		]);
		expect(manifest.climb).toBe(true);
	});
});

describe("block uses, forbidden patterns and object declarations", () => {
	const block: KindSource = {
		name: "block",
		file: "k.ts",
		suffix: ".blocks.ts",
		about: "",
		refs: {},
		guards: [],
		aliases: [],
		keywords: [],
		uses: { components: ["Block"], prop: "spec" },
	};

	it("reads every binding a component's prop can hold", () => {
		const src = "export const V = () => <><Block spec={codeBlock} /><Block spec={wide ? logBlock : diffBlock} /><Block spec={pick()} /></>;";
		expect(readUses("v.tsx", src, [block]).map((u) => u.use.id)).toEqual([
			"@export:codeBlock",
			"@export:logBlock",
			"@export:diffBlock",
		]);
	});

	it("counts forbidden calls and components, and skips allowed files and suffixes", () => {
		const forbid = [
			{
				rule: "copy-handrolled",
				fix: "use a block",
				calls: ["copyText", "navigator.clipboard.writeText"],
				components: ["CopyButton"],
				allow: ["src/lib/clipboard.ts", "*.actions.ts"],
			},
		];
		const src = "export const V = () => <><CopyButton /><button onClick={() => copyText(a)} /><b onClick={() => navigator.clipboard.writeText(b)} /></>;";
		expect(readForbidden("src/x.tsx", src, forbid)).toEqual([{ rule: "copy-handrolled", count: 3 }]);
		expect(readForbidden("src/lib/clipboard.ts", src, forbid)).toEqual([]);
		expect(readForbidden("src/t.actions.ts", src, forbid)).toEqual([]);
		expect(readForbidden("src/y.tsx", "export const y = 1;", forbid)).toEqual([]);
	});

	it("counts a text pattern no call names, outside its homes", () => {
		const forbid = [{ rule: "time-handmade", fix: "use relTime", patterns: ["toLocale(?:Time|Date)String\\(", "\\}(?:s|m|h|d) ago"], allow: ["src/kit/rel-time.ts"] }];
		const src = "const a = d.toLocaleTimeString(); const b = `${n}m ago`; const c = d.toLocaleDateString();";
		expect(readForbidden("src/x.ts", src, forbid)).toEqual([{ rule: "time-handmade", count: 3 }]);
		expect(readForbidden("src/kit/rel-time.ts", src, forbid)).toEqual([]);
	});

	it("reads exported object declarations and names the ones it cannot read", () => {
		const problems: string[] = [];
		const src = `export const threadObject = defineObject<ThreadCtx, ThreadState>("thread");
const hidden = defineObject<A>("hidden");
export const dyn = defineObject<A>(NAME);`;
		expect(readObjects("t.actions.ts", src, problems)).toEqual([
			{ name: "thread", file: "t.actions.ts", export: "threadObject" },
		]);
		expect(problems).toEqual([
			"t.actions.ts:2: export hidden; the generator reads exports only",
			"t.actions.ts:3: defineObject takes a string literal name",
		]);
	});
});

describe("generate, with id maps, objects, block uses and forbids", () => {
	let root = "";
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});
	const put = (f: string, text: string) => {
		mkdirSync(dirname(join(root, f)), { recursive: true });
		writeFileSync(join(root, f), text);
	};

	it("writes the id → object map, the object interfaces, the resolved uses and the forbidden counts", () => {
		root = mkdtempSync(join(tmpdir(), "registry-gen-"));
		put(
			"src/registry/kinds/widget.ts",
			KIND.replace('aliases: ["defineWidget"],', 'aliases: ["defineWidget"],\n\tindex: "WidgetObjects",').replace(
				'uses: { components: ["Widget"], attribute: "data-widget" }',
				'uses: { components: ["Widget"], prop: "spec" }',
			),
		);
		put(
			"src/a/thread.widgets.ts",
			`export const threadObject = defineObject<Ctx, "live">("thread");
export const rowWidget = define.widget({ id: "thread.row", label: "Row" });
export const diffWidget = define.widget({ id: "diff.file", object: "diffFile", label: "File" });`,
		);
		put("src/a/view.tsx", "export const V = () => <><Widget spec={rowWidget} /><Widget spec={localThing} /><CopyButton /></>;");
		const { manifest, problems } = generate(
			{
				root,
				src: "src",
				kinds: "src/registry/kinds",
				out: "src/registry",
				gallery: "src/design",
				forbid: [{ rule: "copy-handrolled", fix: "use a block", components: ["CopyButton"] }],
			},
		);
		expect(problems).toEqual([]);
		expect(manifest.uses.widget).toEqual([{ id: "thread.row", file: "src/a/view.tsx" }]);
		expect(manifest.objects).toEqual([{ name: "thread", file: "src/a/thread.widgets.ts", export: "threadObject" }]);
		expect(manifest.forbidden).toEqual([
			{ file: "src/a/view.tsx", rule: "copy-handrolled", count: 1, fix: "use a block" },
		]);
		const types = readFileSync(join(root, "src/registry/registry.gen.ts"), "utf8");
		expect(types).toContain('export interface WidgetObjects {\n\t"diff.file": "diffFile";\n\t"thread.row": "thread";\n}');
		expect(types).toContain('\t"thread": CtxOf<(typeof import("../a/thread.widgets"))["threadObject"]>;');
		expect(types).toContain('\t"thread": StatesOf<(typeof import("../a/thread.widgets"))["threadObject"]>;');
	});
});

describe("generate, with a kind only the checks read", () => {
	let root = "";
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});

	it("keeps a runtime: false kind's files out of the startup glob", () => {
		root = mkdtempSync(join(tmpdir(), "registry-gen-"));
		mkdirSync(join(root, "src/registry/kinds"), { recursive: true });
		writeFileSync(join(root, "src/registry/kinds/widget.ts"), KIND);
		writeFileSync(
			join(root, "src/registry/kinds/note.ts"),
			'export const note = defineKind({ name: "note", suffix: ".notes.ts", about: "a note", runtime: false, guards: [g], define: d });',
		);
		generate({ root, src: "src", kinds: "src/registry/kinds", out: "src/registry", gallery: "src/design" });
		const types = readFileSync(join(root, "src/registry/registry.gen.ts"), "utf8");
		expect(types).toContain('export const entryModules = import.meta.glob<Record<string, unknown>>(\n\t[\n\t\t"../**/*.widgets.ts",\n\t],\n\t{ eager: true },\n);');
		expect(types).toContain('export const checkModules = import.meta.glob<Record<string, unknown>>(\n\t[\n\t\t"../**/*.notes.ts",\n\t],\n);');
	});
});

describe("a forbid rule that reads a family's ids", () => {
	const ids = new Map([["agent", ["codex", "copilot", "local", "cursor"]]]);
	const forbid = [{ rule: "id-handmade", fix: "f", ids: "agent", generic: ["local", "cursor"] }];
	const count = (src: string) =>
		readForbidden("src/x.ts", src, forbid, ids)[0]?.count ?? 0;

	it.each([
		["an array element", 'const a = ["codex"];', 1],
		["each element of a multi-line list", 'const a = [\n\t"codex", // one\n\t`copilot`,\n] as const;', 2],
		["a cast element", 'const a = ["codex" as const];', 1],
		["an enum value", 'enum A { C = "codex" }', 1],
		["a bare and a quoted object key", 'const a = { codex: 1, "copilot": 2 };', 2],
		["a shorthand key", "const a = { codex };", 1],
		["a case label", 'switch (h) { case "codex": break; }', 1],
		["a comparison, either side", 'if (h === "codex" || "copilot" !== h) {}', 2],
		["a comment", "// codex and copilot\n", 0],
		["a call argument", 'run("codex", "copilot");', 0],
		["a type union", 'type A = "codex" | "copilot";', 0],
		["a value under another key", 'const a = { harness: "codex" };', 0],
		["`local` alone as a key", "const a = { local: 1 };", 0],
		["`local` alone in a list", 'const a = ["local", "remote"];', 0],
		["`local` compared with a mode", 'if (mode === "local") {}', 0],
		["`local` beside another member", 'const a = ["codex", "local"];', 2],
		["`local` compared with an id", 'if (harnessId === "local") {}', 1],
		["a page `cursor` key", "const a = { cursor: next, limit: 50 };", 0],
		["a page `cursor` in a list of fields", 'const a = ["cursor", "pending"];', 0],
		["`cursor` beside another member", 'const a = { cursor: 1, codex: 2 };', 2],
		["`cursor` compared with an id", 'if (agentId === "cursor") {}', 1],
	])("counts %s", (_what, src, n) => {
		expect(count(src)).toBe(n);
	});
});
