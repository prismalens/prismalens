// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import type { Manifest, ManifestKind } from "../../../../packages/wire/src/registry/manifest.ts";
import {
	behaviourBrief,
	behaviourRows,
	coverage,
	readReport,
	taggedFiles,
} from "./behaviour.ts";
import { ls, planEntry, where } from "./commands.ts";
import { readBehaviourTags } from "./extract.ts";
import { generate, loadConfig } from "./index.ts";

const kind = (k: Partial<ManifestKind> & { suffix: string }): ManifestKind => ({
	file: "k.ts",
	about: "",
	refs: {},
	guards: ["labelled"],
	aliases: [],
	keywords: [],
	...k,
});

const behaviourKind = kind({
	suffix: ".behaviour.ts",
	about: "The one owner of a UI behaviour class.",
	keywords: ["menu", "dropdown", "tabs"],
	scaffold: {
		dir: "src/components/kit",
		imports: ['import { define } from "@/registry/define";'],
		entry:
			'export const {{name}} = define.behaviour({ id: "{{id}}", rows: [] });',
	},
});

function manifest(cases: Manifest["cases"] = []): Manifest {
	return {
		version: 1,
		kinds: { behaviour: behaviourKind },
		entries: {
			behaviour: [
				{
					id: "menu",
					file: "src/components/kit/menu.behaviour.ts",
					export: "menu",
					fields: {
						class: "composite",
						label: "A menu of actions opened from a button or a right-click",
						owner: {
							module: "src/components/kit/MenuImpl.tsx",
							export: "Menu",
						},
						standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/"],
						rows: ["enter-opens", "escape-returns"],
						keywords: ["menu", "dropdown"],
					},
				},
				{
					id: "tabs",
					file: "src/components/kit/tabs.behaviour.ts",
					export: "tabs",
					fields: {
						class: "composite",
						label: "A row of tabs: one tab stop, arrows move and select",
						owner: {
							module: "src/components/kit/Tabs.tsx",
							export: "Tabs",
						},
						standard: ["https://www.w3.org/WAI/ARIA/apg/patterns/tabs/"],
						rows: ["one-tab-stop"],
						keywords: ["tabs"],
					},
				},
			],
		},
		gallery: [],
		uses: {},
		cases,
	};
}

const TAGGED = `// a comment never counts @behaviour:menu#comment
const note = "neither does a string @behaviour:menu#string";
describe("nor a describe title @behaviour:menu#describe", () => {
	test.skip("a skipped test declares nothing @behaviour:menu#skip", () => {});
	test.fixme("a fixme stub declares nothing @behaviour:menu#fixme", async () => {});
	it.todo("a todo declares nothing @behaviour:menu#todo");
	test("Enter opens the menu @behaviour:menu#enter-opens", () => {});
	it("Home selects the first tab @behaviour:tabs#home", () => {});
	test.only("Space opens the menu @behaviour:menu#space-opens", () => {});
	it.slow("End selects the last tab @behaviour:tabs#end", () => {});
	test(\`Down opens the menu @behaviour:menu#down-opens\`, () => {});
});
`;

describe("readBehaviourTags", () => {
	it("reads tags only from the literal title of a test, it, test.only or it.slow", () => {
		expect(readBehaviourTags("e2e/kit-behaviour.spec.ts", TAGGED)).toEqual([
			"menu#down-opens",
			"menu#enter-opens",
			"menu#space-opens",
			"tabs#end",
			"tabs#home",
		]);
		expect(
			readBehaviourTags("e2e/plain.spec.ts", "test('no tag', () => {});"),
		).toEqual([]);
	});
});

const STORIES = `
const meta = { title: "ui/Menu", name: "never a story @behaviour:ui-menu#meta" };
export default meta;
export const Default = {};
export const Drawn = { name: "a state with no play @behaviour:ui-menu#drawn" };
export const Opens = {
	name: "Enter opens the menu on its first item @behaviour:ui-menu#opens-first",
	play: async () => {},
};
export const Wraps = {
	name: \`ArrowDown wraps @behaviour:ui-menu#arrows-wrap\`,
	async play() {},
} satisfies Story;
const Private = {
	name: "not exported @behaviour:ui-menu#private",
	play: async () => {},
};
test("a test call in a stories file @behaviour:ui-menu#test-call", () => {});
`;

describe("readBehaviourTags in a stories file", () => {
	it("reads tags only from the name of an exported story that has a play", () => {
		expect(
			readBehaviourTags("src/components/ui/menu.stories.tsx", STORIES),
		).toEqual(["ui-menu#arrows-wrap", "ui-menu#opens-first"]);
	});

	it("reads no story name from a file that is not a stories file", () => {
		expect(readBehaviourTags("src/components/ui/menu.test.tsx", STORIES)).toEqual(
			["ui-menu#test-call"],
		);
	});
});

describe("behaviour rows, list, brief and coverage", () => {
	const m = manifest([
		{
			file: "e2e/journeys/kit-behaviour.spec.ts",
			conditions: [],
			walks: [],
			surfaces: [],
			behaviours: ["menu#enter-opens"],
		},
	]);

	it("lists menu and tabs with their owners, and where names behaviour first", () => {
		expect(ls(m, "behaviour")).toBe(
			[
				"menu\tA menu of actions opened from a button or a right-click\tsrc/components/kit/menu.behaviour.ts\towner src/components/kit/MenuImpl.tsx#Menu",
				"tabs\tA row of tabs: one tab stop, arrows move and select\tsrc/components/kit/tabs.behaviour.ts\towner src/components/kit/Tabs.tsx#Tabs",
			].join("\n"),
		);
		const answer = where(m, "dropdown menu");
		expect(answer.startsWith("behaviour:")).toBe(true);
		expect(answer).toContain(
			"    menu\tA menu of actions opened from a button or a right-click\tsrc/components/kit/MenuImpl.tsx#Menu",
		);
		expect(answer).toContain(
			"    tabs\tA row of tabs: one tab stop, arrows move and select\tsrc/components/kit/Tabs.tsx#Tabs",
		);
	});

	it("prints a behaviour's standard, rows, lint, tagged tests and a brief-hash", () => {
		const text = behaviourBrief(m, ["menu"]);
		const hashLine = text.split("\n").at(-1) ?? "";
		const body = text.slice(0, text.length - hashLine.length - 1);
		expect(body).toBe(
			[
				"behaviour menu (composite): A menu of actions opened from a button or a right-click",
				"  owner:    src/components/kit/MenuImpl.tsx#Menu",
				"  standard: https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/",
				"  lint:     none",
				"  rows:",
				"    enter-opens\te2e/journeys/kit-behaviour.spec.ts",
				"    escape-returns\tNO TEST",
			].join("\n"),
		);
		expect(hashLine).toBe(
			`brief-hash: ${createHash("sha256").update(body).digest("hex").slice(0, 12)}`,
		);
		expect(behaviourRows(m)).toEqual([
			"menu#enter-opens",
			"menu#escape-returns",
			"tabs#one-tab-stop",
		]);
		expect(taggedFiles(m).get("menu#enter-opens")).toEqual([
			"e2e/journeys/kit-behaviour.spec.ts",
		]);
		expect(taggedFiles(m).get("menu#escape-returns")).toBe(undefined);
	});

	it("reads a Playwright spec title, not its suite, and a Vitest assertion title, not its fullName", () => {
		expect(
			readReport({
				suites: [
					{
						title: "suite @behaviour:menu#enter-opens",
						specs: [
							{
								title: "Enter opens @behaviour:menu#enter-opens",
								tests: [{ expectedStatus: "passed", status: "expected" }],
							},
						],
						suites: [
							{
								specs: [
									{
										title: "flaky @behaviour:menu#escape-returns",
										tests: [{ expectedStatus: "passed", status: "flaky" }],
									},
									{
										title: "skipped @behaviour:tabs#one-tab-stop",
										tests: [{ expectedStatus: "skipped", status: "skipped" }],
									},
								],
							},
						],
					},
				],
			}),
		).toEqual([
			{
				title: "Enter opens @behaviour:menu#enter-opens",
				passed: true,
			},
			{ title: "flaky @behaviour:menu#escape-returns", passed: false },
			{ title: "skipped @behaviour:tabs#one-tab-stop", passed: false },
		]);
		expect(
			readReport({
				testResults: [
					{
						assertionResults: [
							{
								title: "vitest @behaviour:menu#space-opens",
								fullName: "describe vitest @behaviour:menu#ignored",
								status: "passed",
							},
							{
								title: "not passed @behaviour:menu#down-opens",
								status: "failed",
							},
						],
					},
				],
			}),
		).toEqual([
			{ title: "vitest @behaviour:menu#space-opens", passed: true },
			{ title: "not passed @behaviour:menu#down-opens", passed: false },
		]);
	});

	it("fails coverage when a registered row has no passed test, including a skipped or flaky one", () => {
		const report = {
			suites: [
				{
					specs: [
						{
							title: "Enter opens @behaviour:menu#enter-opens",
							tests: [{ expectedStatus: "passed", status: "expected" }],
						},
						{
							title: "Escape @behaviour:menu#escape-returns",
							tests: [{ expectedStatus: "passed", status: "flaky" }],
						},
						{
							title: "one stop @behaviour:tabs#one-tab-stop",
							tests: [{ expectedStatus: "skipped", status: "skipped" }],
						},
					],
				},
			],
		};
		expect(coverage(m, [report])).toEqual({
			problems: [
				"behaviour row menu#escape-returns has no passed test in the reports",
				"behaviour row tabs#one-tab-stop has no passed test in the reports",
			],
			covered: 1,
			total: 3,
		});
		expect(
			coverage(m, [
				{
					testResults: [
						{
							assertionResults: [
								{
									title: "Enter @behaviour:menu#enter-opens",
									status: "passed",
								},
								{
									title: "Escape @behaviour:menu#escape-returns",
									status: "passed",
								},
								{
									title: "one stop @behaviour:tabs#one-tab-stop",
									status: "passed",
								},
							],
						},
					],
				},
			]),
		).toEqual({ problems: [], covered: 3, total: 3 });
	});
});

describe("new behaviour", () => {
	it("writes the entry and one fixme stub per row", () => {
		const m = manifest();
		const { edits } = planEntry(m, "behaviour", "toast", () => null, {
			extra: { rows: "show,hide" },
		});
		expect(edits.map((e) => [e.file, e.created])).toEqual([
			["src/components/kit/toast.behaviour.ts", true],
			["e2e/behaviour/toast.spec.ts", true],
		]);
		expect(edits[0]?.text).toBe(
			[
				"// SPDX-License-Identifier: Apache-2.0",
				"// Copyright 2026 Sumit Patel",
				"",
				'import { define } from "@/registry/define";',
				"",
				'export const toast = define.behaviour({ id: "toast", rows: [] });',
				"",
			].join("\n"),
		);
		expect(edits[1]?.text).toBe(
			[
				"// SPDX-License-Identifier: Apache-2.0",
				"// Copyright 2026 Sumit Patel",
				"",
				'import { test } from "@playwright/test";',
				"",
				'test.fixme("show: assert it at the owner\'s public seam @behaviour:toast#show", async () => {});',
				"",
				'test.fixme("hide: assert it at the owner\'s public seam @behaviour:toast#hide", async () => {});',
			].join("\n") + "\n",
		);
	});
});

describe("new behaviour ids", () => {
	const plan = (id: string) =>
		planEntry(manifest(), "behaviour", id, () => null, {
			extra: { rows: "show" },
		});

	it("refuses a dotted id, which no @behaviour tag can name", () => {
		expect(() => plan("toast.notice")).toThrow(
			/^"toast\.notice" is not [^:]*\bid\b/,
		);
	});

	it("accepts words joined by -", () => {
		expect(plan("toast-notice").edits.map((e) => e.file)).toEqual([
			"src/components/kit/toast-notice.behaviour.ts",
			"e2e/behaviour/toast-notice.spec.ts",
		]);
	});
});

describe("generate keeps behaviour tags from test titles only", () => {
	let root = "";
	afterEach(() => {
		if (root) rmSync(root, { recursive: true, force: true });
	});

	it("records a test title's tag and drops a tag in a comment, a string, a describe and a fixme", () => {
		root = mkdtempSync(join(tmpdir(), "registry-behaviour-"));
		mkdirSync(join(root, "src/registry/kinds"), { recursive: true });
		mkdirSync(join(root, "src/kit"), { recursive: true });
		mkdirSync(join(root, "e2e"), { recursive: true });
		mkdirSync(join(root, "src/design"), { recursive: true });
		writeFileSync(
			join(root, "src/registry/kinds/behaviour.ts"),
			`import { defineKind } from "@prismalens/wire/registry";
export const behaviour = defineKind({
	name: "behaviour",
	suffix: ".behaviour.ts",
	about: "A behaviour.",
	schema,
	refs: {},
	guards: [labelled],
	keywords: ["menu", "dropdown"],
	define: defineBehaviour,
});`,
		);
		writeFileSync(
			join(root, "src/kit/menu.behaviour.ts"),
			`export const menu = define.behaviour({
	id: "menu",
	class: "composite",
	label: "A menu",
	owner: { module: "src/kit/Menu.tsx", export: "Menu" },
	standard: ["https://example.test/menu"],
	rows: ["enter-opens", "missing"],
	keywords: ["menu"],
});`,
		);
		writeFileSync(join(root, "e2e/menu.test.ts"), TAGGED);
		const { manifest: built, problems } = generate(
			{
				root,
				src: "src",
				kinds: "src/registry/kinds",
				out: "src/registry",
				gallery: "src/design",
				cases: ["e2e"],
			},
			{ write: false },
		);
		expect(problems).toEqual([]);
		expect(built.cases).toEqual([
			{
				file: "e2e/menu.test.ts",
				conditions: [],
				walks: [],
				surfaces: [],
				behaviours: [
					"menu#down-opens",
					"menu#enter-opens",
					"menu#space-opens",
					"tabs#end",
					"tabs#home",
				],
			},
		]);
		expect(coverage(built, [])).toEqual({
			problems: [
				"behaviour row menu#enter-opens has no passed test in the reports",
				"behaviour row menu#missing has no passed test in the reports",
			],
			covered: 0,
			total: 2,
		});
	});
});

describe("registry coverage command", () => {
	let root = "";
	afterEach(() => {
		vi.restoreAllMocks();
		if (root) rmSync(root, { recursive: true, force: true });
	});

	const writeRepo = () => {
		root = mkdtempSync(join(tmpdir(), "registry-coverage-"));
		mkdirSync(join(root, "src/registry/kinds"), { recursive: true });
		mkdirSync(join(root, "src/kit"), { recursive: true });
		mkdirSync(join(root, "src/design"), { recursive: true });
		writeFileSync(
			join(root, "src/registry/kinds/behaviour.ts"),
			`export const behaviour = defineKind({
	name: "behaviour",
	suffix: ".behaviour.ts",
	about: "A behaviour.",
	schema,
	refs: {},
	guards: [],
	keywords: ["menu"],
	define: defineBehaviour,
});`,
		);
		writeFileSync(
			join(root, "src/kit/menu.behaviour.ts"),
			`export const menu = define.behaviour({
	id: "menu",
	class: "composite",
	label: "A menu",
	rows: ["open"],
	keywords: ["menu"],
	owner: { module: "src/kit/Menu.tsx", export: "Menu" },
	standard: [],
});`,
		);
		const cfgFile = join(root, "registry.config.json");
		writeFileSync(
			cfgFile,
			JSON.stringify({
				src: "src",
				kinds: "src/registry/kinds",
				out: "src/registry",
				gallery: "src/design",
			}),
		);
		return cfgFile;
	};

	it("exits 1 when a registered row has no passed test, and 0 when the report passed it", () => {
		const cfgFile = writeRepo();
		const missed = join(root, "missed.json");
		writeFileSync(
			missed,
			JSON.stringify({
				suites: [
					{
						specs: [
							{
								title: "opens @behaviour:menu#open",
								tests: [{ expectedStatus: "passed", status: "flaky" }],
							},
						],
					},
				],
			}),
		);
		const log = vi.spyOn(console, "log").mockReturnValue(undefined);
		const err = vi.spyOn(console, "error").mockReturnValue(undefined);
		expect(main(["--config", cfgFile, "coverage", "--report", missed])).toBe(1);
		expect(log.mock.calls).toEqual([["behaviour rows: 0 of 1 passed"]]);
		expect(err.mock.calls).toEqual([
			["behaviour row menu#open has no passed test in the reports"],
		]);
		const passed = join(root, "passed.json");
		writeFileSync(
			passed,
			JSON.stringify({
				testResults: [
					{
						assertionResults: [
							{ title: "opens @behaviour:menu#open", status: "passed" },
						],
					},
				],
			}),
		);
		log.mockClear();
		err.mockClear();
		expect(main(["--config", cfgFile, "coverage", "--report", passed])).toBe(0);
		expect(log.mock.calls).toEqual([["behaviour rows: 1 of 1 passed"]]);
		expect(err.mock.calls).toEqual([]);
	});
});

describe("the frontend behaviour index", () => {
	let live: Manifest;
	// One scan of the whole frontend, shared: it takes tens of seconds on CI.
	beforeAll(() => {
		const repo = join(
			dirname(fileURLToPath(import.meta.url)),
			"..",
			"..",
			"..",
			"..",
		);
		const cfg = loadConfig(
			join(repo, "apps/web/registry.config.json"),
		);
		live = generate(cfg, { write: false }).manifest;
	}, 120_000);

	it("pnpm registry ls behaviour prints menu and tabs with their owners", () => {
		const lines = ls(live, "behaviour").split("\n");
		expect(
			lines.filter((l) => l.startsWith("menu\t") || l.startsWith("tabs\t")),
		).toEqual([
			"menu\tA menu of actions opened from a button or a right-click\tsrc/components/kit/menu.behaviour.ts\towner src/components/kit/MenuImpl.tsx#Menu",
			"tabs\tA row of tabs: one tab stop, arrows move and select\tsrc/components/kit/tabs.behaviour.ts\towner src/components/kit/Tabs.tsx#Tabs",
		]);
	});

	it("where names behaviour first", () => {
		const answer = where(live, "dropdown menu");
		expect(answer.startsWith("behaviour:")).toBe(true);
		expect(answer).toContain(
			"    menu\tA menu of actions opened from a button or a right-click\tsrc/components/kit/MenuImpl.tsx#Menu",
		);
		expect(answer).toContain(
			"    tabs\tA row of tabs: one tab stop, arrows move and select\tsrc/components/kit/Tabs.tsx#Tabs",
		);
	});

	it("brief menu prints its contract, every row with a tagged test, and a correct brief-hash", () => {
		const text = behaviourBrief(live, ["menu"]);
		const hashLine = text.split("\n").at(-1) ?? "";
		const body = text.slice(0, text.length - hashLine.length - 1);
		const [contract, rows = ""] = body.split("\n  rows:\n");
		expect(contract).toBe(
			[
				"behaviour menu (composite): A menu of actions opened from a button or a right-click",
				"  owner:    src/components/kit/MenuImpl.tsx#Menu",
				"  standard: https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/",
				"  lint:     none",
			].join("\n"),
		);
		// Which test files tag a row is free; each row names at least one.
		expect(
			rows
				.split("\n")
				.map((row) =>
					row.replace(/\t[^\t]+\.(spec|test)\.tsx?$/, "\t<tagged>"),
				),
		).toEqual([
			"    enter-opens\t<tagged>",
			"    space-opens\t<tagged>",
			"    down-opens\t<tagged>",
			"    arrows-move\t<tagged>",
			"    escape-returns\t<tagged>",
			"    tab-closes\t<tagged>",
			"    shift-f10\t<tagged>",
		]);
		expect(text.includes("NO TEST")).toBe(false);
		expect(hashLine).toBe(
			`brief-hash: ${createHash("sha256").update(body).digest("hex").slice(0, 12)}`,
		);
	});
});
