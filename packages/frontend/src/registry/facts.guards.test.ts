// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type GuardCtx,
	type Manifest,
	type ManifestEntry,
	refsResolve,
} from "@prismalens/registry";
import { describe, expect, it } from "vitest";
import {
	factsData,
	factsTests,
	factsWhy,
	factsWords,
	owedProblems,
	partsAnswered,
} from "./guards";
import { fingerprint, type OwedRow, owedRowProblems, parseOwed } from "./owed";
import manifestText from "./registry.manifest.json?raw";

const committed = JSON.parse(manifestText) as Manifest;
const FULL = {
	data: ["threads.feed", "src/lib/thread-list.ts#threadList"],
	words: { status: ["failed"] },
	why: { line: "Shows each thread once.", issue: 1101 },
	tests: ["src/components/home/HomeComposer.default-project.test.tsx"],
};
const surface = (id: string, extra: Record<string, unknown> = {}): ManifestEntry => ({
	id,
	file: "src/components/shell/x.surface.ts",
	export: "x",
	fields: { id, label: "X actions", menus: {}, states: { default: "help", phone: "help" }, marks: [], ...extra } as ManifestEntry["fields"],
});
/** The committed surfaces with `extra` added, so their owed rows still find them. */
function ctx(extra: ManifestEntry[]): GuardCtx {
	const entries = [...(committed.entries.surface ?? []), ...extra];
	return {
		kind: "surface",
		manifest: { ...committed, entries: { ...committed.entries, surface: entries } },
		entries,
		live: () => new Map(),
	};
}
const row = (e: ManifestEntry, fields: string): OwedRow => ({
	kind: "surface",
	id: e.id,
	print: fingerprint(e.fields),
	fields: new Set(fields.split(",")),
});

describe("the four fact fields on surface, area and block entries", () => {
	it("pass over the committed entries, whose missing facts registry.owed.tsv lists", () => {
		const problems = (["surface", "area", "block"] as const).flatMap((kind) => {
			const entries = committed.entries[kind] ?? [];
			const c: GuardCtx = { kind, manifest: committed, entries, live: () => new Map() };
			return [factsData, factsWords, factsWhy, factsTests].flatMap((g) => g.check(c));
		});
		expect(problems).toEqual([]);
	});

	it("a new entry without a fact fails each field's guard, naming the field", () => {
		const c = ctx([surface("new.card")]);
		expect([factsData, factsWords, factsWhy, factsTests].flatMap((g) => g.check(c))).toEqual([
			'surface "new.card" has no data',
			'surface "new.card" has no words',
			'surface "new.card" has no why',
			'surface "new.card" has no tests',
		]);
	});

	it("an owed entry passes while it is unchanged and fails once it changes, because its fingerprint no longer matches", () => {
		const before = surface("old.card");
		const owed = [row(before, "data,words,why,tests")];
		expect(owedProblems("surface", [before], "data", owed)).toEqual([]);
		const changed = surface("old.card", { marks: ["status"] });
		expect(owedProblems("surface", [changed], "data", owed)).toEqual([
			'surface "old.card" has no data; it changed since registry.owed.tsv listed it, so it owes its facts now',
		]);
	});

	it("an owed row for a field the entry now has, or for an entry that is gone, must be removed", () => {
		const done = surface("done.card", { data: ["threads.feed"] });
		expect(owedProblems("surface", [done], "data", [row(surface("done.card"), "data")])).toEqual([
			'registry.owed.tsv still owes data for surface "done.card", which has it: remove data from its row',
		]);
		expect(owedProblems("surface", [], "data", [row(surface("gone.card"), "data")])).toEqual([
			'registry.owed.tsv owes facts for surface "gone.card", which no longer exists: remove its row',
		]);
	});

	it("the fingerprint ignores the fact fields, so filling them never reads as a change", () => {
		expect(fingerprint(surface("a.card", FULL).fields)).toBe(fingerprint(surface("a.card").fields));
		expect(fingerprint(surface("a.card", { marks: ["pr"] }).fields)).not.toBe(fingerprint(surface("a.card").fields));
	});

	it("data names a contract procedure or a module's export that exists", () => {
		const c = ctx([
			surface("a.card", {
				...FULL,
				data: ["threads.feed", "attention.threadRead", "drafts.get", "references.search", "references.get", "threads.nope", "threads", "threads.method", "threads.feed.list", "nothing.here", "src/lib/thread-list.ts#threadList", "src/lib/thread-list.ts#nope", "src/lib/attention/notify-rules.ts#decide", "src/lib/attention/notify-rules.ts#decideAttention", "src/gone.ts#x"],
			}),
		]);
		expect(factsData.check(c)).toEqual([
			'surface "a.card" data "references.get" is not a procedure of the references contract',
			'surface "a.card" data "threads.nope" is not a procedure of the threads contract',
			'surface "a.card" data "threads" is not a procedure of the threads contract',
			'surface "a.card" data "threads.method" is not a procedure of the threads contract',
			'surface "a.card" data "threads.feed.list" is not a procedure of the threads contract',
			'surface "a.card" data "nothing.here" names no contract in the router',
			'surface "a.card" data "src/lib/thread-list.ts#nope": src/lib/thread-list.ts does not export nope',
			'surface "a.card" data "src/lib/attention/notify-rules.ts#decideAttention": src/lib/attention/notify-rules.ts does not export decideAttention',
			'surface "a.card" data "src/gone.ts#x": src/gone.ts does not exist',
		]);
	});

	it("tests name test files that exist", () => {
		const c = ctx([surface("a.card", { ...FULL, tests: ["src/components/home/HomeComposer.default-project.test.tsx", "src/components/home/HomeComposer.tsx", "src/none.test.ts", "e2e/journeys/design-matrix.spec.ts"] })]);
		expect(factsTests.check(c)).toEqual([
			'surface "a.card" tests "src/components/home/HomeComposer.tsx" is not a test file (*.test.ts[x], *.spec.ts or *.feature)',
			'surface "a.card" tests "src/none.test.ts" does not exist',
		]);
	});

	it("words name members of the status kinds, the marks and the conditions, so a renamed or invented word fails", () => {
		const c = ctx([surface("a.card", { ...FULL, words: { status: ["failed", "broken"], marks: ["status", "glow"], conditions: ["net.nowhere"] } })]);
		expect(refsResolve.check(c).filter((p) => p.includes("a.card"))).toEqual([
			'surface "a.card" words.conditions names condition "net.nowhere", which does not exist',
			'surface "a.card" words.marks names mark "glow", which does not exist',
			'surface "a.card" words.status names statusKind "broken", which does not exist',
		]);
	});

	it("why carries one line and an issue number", () => {
		expect(factsWhy.check(ctx([surface("a.card", { ...FULL, why: { line: "Shows each thread once.", issue: 1101 } })]))).toEqual([]);
		expect(factsWhy.check(ctx([surface("a.card", { ...FULL, why: { line: "x", issue: 0 } })]))).toEqual([
			'surface "a.card" why names issue 0; give the issue that holds the story',
		]);
		expect(factsWhy.check(ctx([surface("a.card", { ...FULL, why: { line: "First\nSecond", issue: 1101 } })]))).toEqual([
			'surface "a.card" why.line holds a line break; say it in one line',
		]);
	});

	it("an owed row names a screen kind, a fingerprint and fact fields, or the ledger fails", () => {
		expect(
			owedRowProblems(
				parseOwed(
					"surface\tthread.row\ta5f58d90ddd2\tdata,why\nscreen\tx.card\ta5f58d90ddd2\tdata\nblock\ty.card\ta5f58d90ddd2\t\narea\tcore\ta5f58d90ddd2\tdata,colour\nsurface\tz.card\t\tdata\n",
				),
			),
		).toEqual([
			'registry.owed.tsv row "screen x.card" names kind "screen"; owed rows are for surface, area or block',
			'registry.owed.tsv row "block y.card" owes no fields; remove the row',
			'registry.owed.tsv row "area core" owes "colour", which is no fact field (data, words, why, tests)',
			'registry.owed.tsv row "surface z.card" has no fingerprint',
		]);
	});

	it("parses owed rows, skipping comments", () => {
		expect(parseOwed("# kind\tid\tprint\tfields\nsurface\tthread.row\tabc\tdata,why\n")).toEqual([
			{ kind: "surface", id: "thread.row", print: "abc", fields: new Set(["data", "why"]) },
		]);
	});
});

describe("the parts of a surface", () => {
	const reach = {
		hover: "Its whole name",
		press: "Opens it",
		menu: "Open, Copy",
		drag: "Nothing: it is a control",
		keys: "Tab, Enter",
		touch: "Tap",
	};
	const check = (parts: Record<string, unknown>) =>
		partsAnswered.check(ctx([surface("new.card", { parts })]));

	it("pass when each state is drawn and each way in is answered", () => {
		expect(check({ name: { states: { on: "help" }, reach } })).toEqual([]);
	});

	it("fail on a state with no case, a way in with no answer, a bare Nothing and a part with no state", () => {
		const { touch: _touch, ...untouched } = reach;
		expect(
			check({
				name: { states: { on: "never-drawn" }, reach: untouched },
				mark: { states: {}, reach: { ...reach, drag: "Nothing." } },
			}),
		).toEqual([
			'surface "new.card" part "name" state "on" names "never-drawn", which the gallery does not draw',
			'surface "new.card" part "name" does not say what touch does',
			'surface "new.card" part "mark" has no state',
			'surface "new.card" part "mark" says drag does nothing, without why',
		]);
	});
});
