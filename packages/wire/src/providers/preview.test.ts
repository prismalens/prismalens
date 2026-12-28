// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../../../../tools/registry/src/cli.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { definePreview, PreviewRegistry, type PreviewSpec } from "./preview.ts";

const PKG = fileURLToPath(new URL("../..", import.meta.url));
// Inside the package, so the copy resolves zod and the registry from its node_modules.
const ROOT = join(PKG, ".tmp", `preview-${process.pid}`);
const CFG = join(ROOT, "registry.config.json");
const FILE = join(ROOT, "src/providers/previews/groups.preview.ts");

/** The collector every build runs, on a copy of this package. */
const gen = () => {
	const err: string[] = [];
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	const error = vi.spyOn(console, "error").mockImplementation((s) => void err.push(String(s)));
	try {
		return { code: main(["--config", CFG, "gen"]), err: err.join("\n") };
	} finally {
		log.mockRestore();
		error.mockRestore();
	}
};

const GROUPS = {
	id: "groups",
	label: "Groups",
	sentence: "Put threads in named groups.",
	turnedOff: { says: "The list shows without groups." },
	leaves: { when: "a person can group on a phone" },
};
const write = (entry: object) =>
	writeFileSync(
		FILE,
		`import { definePreview } from "../preview.ts";\nexport const groups = definePreview(${JSON.stringify(entry)} as never);\n`,
	);

beforeAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(join(ROOT, "src"), { recursive: true });
	cpSync(join(PKG, "src"), join(ROOT, "src"), {
		recursive: true,
		filter: (f) => !f.endsWith(".test.ts") && !f.endsWith(".preview.ts"),
	});
	writeFileSync(CFG, JSON.stringify({ collect: "module", src: "src/providers", kinds: "src/providers/kinds", out: "src/providers" }));
});
beforeEach(() => {
	rmSync(join(ROOT, "src/providers/previews"), { recursive: true, force: true });
	mkdirSync(join(ROOT, "src/providers/previews"), { recursive: true });
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("the check every build runs on its previews", () => {
	it("passes with none, so the last one can leave", () => {
		expect(gen()).toEqual({ code: 0, err: "" });
	});

	it.each([
		["no issue", GROUPS.leaves],
		["a public issue", { ...GROUPS.leaves, tracks: "#1234" }],
	])("passes and lists one that says what must be true to leave, with %s", async (_, leaves) => {
		write({ ...GROUPS, leaves });
		expect(gen()).toEqual({ code: 0, err: "" });
		const { builtIn } = await import(pathToFileURL(join(ROOT, "src/providers/registry.gen.ts")).href);
		expect(new PreviewRegistry(builtIn).list().map((p) => p.id)).toEqual(["groups"]);
	});

	it.each([
		["says nothing about leaving", undefined, ['preview "groups" does not say what must be true to leave']],
		["leaves what must be true blank", { tracks: "#12", when: " " }, ['preview "groups" does not say what must be true to leave']],
		["tracks a private number", { tracks: "AB-54", when: "done" }, ['preview "groups" tracks something that is not a public issue']],
		["tracks issue #0", { tracks: "#0", when: "done" }, ['preview "groups" tracks something that is not a public issue']],
		["tracks nothing", { tracks: "", when: "done" }, ['preview "groups" tracks something that is not a public issue']],
	])("fails one that %s", (_, leaves, problems) => {
		write({ ...GROUPS, leaves });
		const out = gen();
		expect(out.code).toBe(1);
		expect(out.err.match(/\[preview\/leaves\] (.*?)\. Fix/g)).toEqual(
			problems.map((p) => `[preview/leaves] ${p}. Fix`),
		);
	});

	it("fails one that still has the template's words", () => {
		write({ ...GROUPS, sentence: "TODO: what a person gets, in one sentence." });
		const out = gen();
		expect(out.code).toBe(1);
		expect(out.err).toContain('[preview/written] preview "groups" still has the template\'s words');
	});
});

describe("PreviewRegistry", () => {
	const make = (id: string, label: string) => definePreview({ ...(GROUPS as PreviewSpec), id, label });

	it("lists them by their words on the page", () => {
		const r = new PreviewRegistry({ "src/providers/previews/b.preview.ts": { b: make("b", "Queue") } });
		r.contribute("a test", [make("a", "Zones"), make("c", "Groups")]);
		expect(r.list().map((p) => p.label)).toEqual(["Groups", "Queue", "Zones"]);
	});

	it("refuses an id twice, naming where the second came from", () => {
		const r = new PreviewRegistry({ "src/providers/previews/b.preview.ts": { b: make("b", "Queue") } });
		expect(() => r.contribute("a test", [make("b", "Other")])).toThrow("duplicate preview b from a test");
	});
});
