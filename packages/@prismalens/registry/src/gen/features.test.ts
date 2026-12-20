// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../cli.ts";
import type { Literal, Manifest, ManifestEntry } from "../manifest.ts";
import { featureMap, featureProblems, readDeclared, touches } from "./features.ts";

let root = "";
const temp = () => {
	root = mkdtempSync(join(tmpdir(), "registry-features-"));
};
const put = (f: string, text: string) => {
	mkdirSync(dirname(join(root, f)), { recursive: true });
	writeFileSync(join(root, f), text);
};
afterEach(() => {
	vi.restoreAllMocks();
	if (root) rmSync(root, { recursive: true, force: true });
	root = "";
});

const entry = (id: string, file: string, fields: Record<string, Literal> = {}): ManifestEntry => ({ id, file, export: id, fields });

const feature = (fields: Record<string, Literal> = {}) =>
	entry("add-agent", "src/f.ts", { id: "add-agent", label: "Add agent", removal: "Delete the agents folder.", ...fields });

/** Two places, palette (actions) and config (settings), and one feature. */
const manifest = (entries: Record<string, ManifestEntry[]>, places: Record<string, string> = { palette: "action", config: "setting" }): Manifest => ({
	version: 1,
	kinds: {},
	entries,
	gallery: [],
	uses: {},
	closed: { featurePlace: { file: "src/places.ts", members: Object.fromEntries(Object.entries(places).map(([id, kind]) => [id, { kind }])) } },
});

const named = () => ({
	feature: [feature()],
	action: [entry("agent.add", "src/a.ts", { feature: "add-agent" })],
	setting: [entry("agent.path", "src/s.ts", { feature: ["add-agent"] })],
	surface: [],
});

const problem = (body: string) => expect.stringMatching(new RegExp(`^\\[feature/map\\] .*${body}.*Fix: \\S`));

describe("readDeclared", () => {
	it("reads one entry per key of a record, through same-file spreads", () => {
		temp();
		put("src/cmds.ts", 'const BASE = { group: "cli" };\nexport const COMMANDS = {\n\tclean: { ...BASE, about: "Clean" },\n\tdoctor: { about: "Check" },\n};\n');
		expect(readDeclared(root, { kind: "command", file: "src/cmds.ts", record: "COMMANDS" })).toEqual({
			entries: [
				{ id: "clean", file: "src/cmds.ts", export: "COMMANDS", fields: { group: "cli", about: "Clean" } },
				{ id: "doctor", file: "src/cmds.ts", export: "COMMANDS", fields: { about: "Check" } },
			],
			problems: [],
		});
	});

	it("reads the default call of each non-test file directly in a dir, skipping the rest", () => {
		temp();
		put("src/cli/clean.ts", 'export default defineCommand({ meta: { name: "clean" } });\n');
		put("src/cli/util.ts", "export const x = 1;\n");
		put("src/cli/clean.test.ts", 'export default defineCommand({ meta: { name: "tested" } });\n');
		put("src/cli/sub/deep.ts", 'export default defineCommand({ meta: { name: "deep" } });\n');
		const r = readDeclared(root, { kind: "command", dir: "src/cli", call: "defineCommand" });
		expect(r.problems).toEqual([]);
		expect(r.entries.map(({ id, file, export: e }) => ({ id, file, export: e }))).toEqual([{ id: "clean", file: "src/cli/clean.ts", export: "default" }]);
	});

	it("reports one problem and no entries for a missing record file and a dir that yields nothing", () => {
		temp();
		put("src/cli/util.ts", "export const x = 1;\n");
		expect(readDeclared(root, { kind: "command", file: "src/gone.ts", record: "COMMANDS" })).toEqual({
			entries: [],
			problems: [expect.stringMatching(/^\[workspace\/declared\] src\/gone\.ts/)],
		});
		expect(readDeclared(root, { kind: "command", dir: "src/cli", call: "defineCommand" })).toEqual({
			entries: [],
			problems: [expect.stringMatching(/^\[workspace\/declared\] src\/cli/)],
		});
	});
});

describe("featureProblems", () => {
	it("is silent when every place is named or excused, and when there is no feature key", () => {
		expect(featureProblems(manifest(named()))).toEqual([]);
		expect(featureProblems(manifest({ ...named(), setting: [], feature: [feature({ none: { config: "Nothing to set." } })] }))).toEqual([]);
		expect(featureProblems(manifest({ action: [], setting: [] }))).toEqual([]);
	});

	it("names an empty place with no reason, and one with only a blank reason", () => {
		const empty = problem('feature "add-agent" has nothing in config and no reason');
		expect(featureProblems(manifest({ ...named(), setting: [] }))).toEqual([empty]);
		expect(featureProblems(manifest({ ...named(), setting: [], feature: [feature({ none: { config: "  " } })] }))).toEqual([empty]);
	});

	it("refuses a reason beside an entry, and a reason for no place", () => {
		expect(featureProblems(manifest({ ...named(), feature: [feature({ none: { config: "Nothing to set." } })] }))).toEqual([problem("config")]);
		expect(featureProblems(manifest({ ...named(), feature: [feature({ none: { nowhere: "Why." } })] }))).toEqual([problem("nowhere")]);
	});

	it("refuses a missing and a blank removal", () => {
		const { removal: _removal, ...without } = feature().fields;
		expect(featureProblems(manifest({ ...named(), feature: [entry("add-agent", "src/f.ts", without)] }))).toEqual([problem('"add-agent".*remov')]);
		expect(featureProblems(manifest({ ...named(), feature: [feature({ removal: " " })] }))).toEqual([problem('"add-agent".*remov')]);
	});

	it("names an entry's unknown feature and a place whose kind has no entries key", () => {
		expect(featureProblems(manifest({ ...named(), surface: [entry("x.panel", "src/x.ts", { feature: "ghost" })] }))).toEqual([problem("ghost")]);
		const places = { palette: "action", config: "setting", docs: "page" };
		expect(featureProblems(manifest({ ...named(), feature: [feature({ none: { docs: "No page." } })] }, places))).toEqual([problem("page")]);
	});
});

describe("featureMap", () => {
	it("lists each place's entries or reason and an action's menu surfaces, and nothing for an unknown id", () => {
		const m = manifest({
			...named(),
			feature: [feature({ none: { config: "Nothing to set." } })],
			setting: [],
			surface: [
				entry("thread.row", "src/r.ts", { menus: { context: ["agent.add"] } }),
				entry("app.bar", "src/b.ts", { menus: { more: ["agent.add"] } }),
				entry("side.panel", "src/p.ts", { menus: { context: ["other.run"] } }),
			],
		});
		const lines = featureMap(m, "add-agent")?.split("\n") ?? [];
		expect(lines).toEqual([
			"add-agent: Add agent",
			expect.stringMatching(/palette.*agent\.add.*\(in (thread\.row, app\.bar|app\.bar, thread\.row)\)$/),
			expect.stringMatching(/config.*none: Nothing to set\.$/),
			expect.stringContaining("Delete the agents folder."),
		]);
		expect(featureMap(m, "ghost")).toBeUndefined();
	});
});

describe("touches", () => {
	const prefix = (kind: string) => `packages/${kind}`;
	const areasOf = (path: string) => (path === "packages/setting/src/s.ts" ? ["settings"] : []);
	const run = (paths: string[], areas: string[], all: string | null = null) => touches(manifest(named()), paths, { areas, all }, areasOf, prefix);

	it("lists a feature whose entry's file is among the paths", () => {
		const out = run(["packages/action/src/a.ts"], []);
		expect(out.split("\n")[0]).toBe("areas: none");
		expect(out).toContain("add-agent");
		expect(out).not.toContain("no feature to re-check");
	});

	it("lists a feature with an entry in a reached area, and every feature when all is set", () => {
		const reached = run(["README.md"], ["settings", "shell"]);
		expect(reached.split("\n")[0]).toBe("areas: settings, shell");
		expect(reached).toContain("add-agent");
		const all = run(["README.md"], [], "lockfile changed");
		expect(all.split("\n")[0]).toBe("areas: all (lockfile changed)");
		expect(all).toContain("add-agent");
	});

	it("says there is no feature to re-check when nothing reaches one", () => {
		const out = run(["src/a.ts"], ["shell"]);
		expect(out.split("\n")[0]).toBe("areas: shell");
		expect(out).toContain("no feature to re-check");
		expect(out).not.toContain("add-agent");
	});
});

describe("registry gen", () => {
	const kind = (name: string) =>
		`import { defineKind } from "@prismalens/registry";\nexport const ${name} = defineKind({\n\tname: "${name}",\n\tsuffix: ".${name}s.ts",\n\tabout: "A ${name}.",\n\tschema,\n\trefs: {},\n\tguards: [labelled],\n\tdefine: defineIt,\n});`;
	const featureSrc = (extra: string) => `export const f = define.feature({ id: "add-agent", label: "Add agent", removal: "Delete it."${extra} });`;

	it("returns 1 naming the empty place, then 0 once the feature gives a reason", () => {
		temp();
		for (const name of ["action", "setting", "feature"]) put(`src/registry/kinds/${name}.ts`, kind(name));
		put("src/registry/closed/places.ts", 'defineClosed("featurePlace", ["palette", "config"], { palette: { kind: "action" }, config: { kind: "setting" } });');
		put("src/a/a.actions.ts", 'export const a = define.action({ id: "agent.add", label: "Add agent", feature: "add-agent" });');
		put("src/a/s.settings.ts", 'export const s = define.setting({ id: "other.path", label: "Path" });');
		put("src/a/f.features.ts", featureSrc(""));
		put("src/design/.keep", "");
		put("registry.config.json", JSON.stringify({ src: "src", kinds: "src/registry/kinds", out: "src/registry", gallery: "src/design", closed: "src/registry/closed", workspace: "registry.workspace.json" }));
		put("registry.workspace.json", JSON.stringify({ hosts: ["registry.config.json"] }));
		const error = vi.spyOn(console, "error").mockReturnValue(undefined);
		vi.spyOn(console, "log").mockReturnValue(undefined);
		const gen = () => main(["--config", join(root, "registry.config.json"), "gen"]);
		expect(gen()).toBe(1);
		expect(error.mock.calls).toEqual([[problem('feature "add-agent" has nothing in config and no reason')]]);
		error.mockClear();
		put("src/a/f.features.ts", featureSrc(', none: { config: "Nothing to set." }'));
		expect(gen()).toBe(0);
		expect(error.mock.calls).toEqual([]);
	});
});
