// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	bump,
	compare,
	countText,
	exempt,
	formatTsv,
	HEADER,
	held,
	isTestFile,
	KERNEL,
	KERNEL_FIX,
	lintFacts,
	parseTsv,
} from "./ratchet.ts";

describe("the ratchet TSV", () => {
	it("heads the file with the rule that a count only falls", () => {
		expect(HEADER).toBe("# file\trule\tcount (only lowered; a rise is fixed in the code)");
	});

	it("round-trips sorted facts and drops zero counts", () => {
		const facts = new Map<string, number>();
		bump(facts, "src/b.ts", "L3");
		bump(facts, "src/a.ts", "as-never", 2);
		bump(facts, "src/c.ts", "L5", 0);
		const text = formatTsv(facts);
		expect(text).toBe(`${HEADER}\nsrc/a.ts\tas-never\t2\nsrc/b.ts\tL3\t1\n`);
		expect(Array.from(parseTsv(text).facts)).toEqual([
			["src/a.ts\tas-never", 2],
			["src/b.ts\tL3", 1],
		]);
	});

	it("names a malformed line, a duplicate and unsorted lines", () => {
		const { problems } = parseTsv("b.ts\tL1\t1\na.ts\tL1\t1\na.ts\tL1\t2\nbad line\n");
		expect(problems).toEqual([
			"ratchet lists a.ts L1 twice",
			'ratchet line 4 is not "file<TAB>rule<TAB>count>0": bad line',
			"ratchet lines are not sorted",
		]);
	});
});

describe("counting", () => {
	it("counts suppressions and never-casts per file", () => {
		const facts = new Map<string, number>();
		countText(facts, "a.ts", "// biome-ignore lint/x: y\nconst a = b as never;\nconst c = d as never;\nconst e = f as nevermore;");
		expect(Array.from(facts)).toEqual([
			["a.ts\tbiome-ignore", 1],
			["a.ts\tas-never", 2],
		]);
	});

	it("counts only plugin diagnostics that carry a rule tag", () => {
		const facts = new Map<string, number>();
		lintFacts(
			{
				diagnostics: [
					{ category: "plugin", message: "[L3] inline", location: { path: "src\\a.tsx" } },
					{ category: "plugin", message: "[L3] inline", location: { path: "src\\a.tsx" } },
					{ category: "plugin", message: "A raw colour", location: { path: "src\\a.tsx" } },
					{ category: "lint/style/x", message: "[L3] not a plugin", location: { path: "src\\b.tsx" } },
				],
			},
			(p) => p.split("\\").join("/"),
			facts,
		);
		expect(Array.from(facts)).toEqual([["src/a.tsx\tL3", 2]]);
	});
});

describe("compare", () => {
	it("fails a rise, including a new file, and a stale line, each naming its fix", () => {
		const listed = new Map([
			["a.ts\tL3", 2],
			["b.ts\tas-never", 3],
		]);
		const actual = new Map([
			["a.ts\tL3", 3],
			["b.ts\tas-never", 1],
			["c.ts\tbiome-ignore", 1],
		]);
		expect(compare(listed, actual)).toEqual([
			"a.ts: L3 rose from 2 to 3. Fix the new hit as its lint message says.",
			"c.ts: biome-ignore rose from 0 to 1. Fix the cause instead of suppressing or casting it.",
			"b.ts: as-never fell from 3 to 1. Lower the ratchet: run `pnpm registry ratchet --write` and commit it.",
		]);
	});

	it("holds when nothing moved", () => {
		const same = new Map([["a.ts\tL3", 2]]);
		expect(compare(same, new Map(same))).toEqual([]);
	});
});

describe("compare, with a rule's own fix", () => {
	it("prints the forbidden rule's fix instead of the lint default", () => {
		expect(
			compare(new Map(), new Map([["a.tsx\tcopy-handrolled", 1]]), new Map([["copy-handrolled", "Render <Block>"]])),
		).toEqual([
			"a.tsx: copy-handrolled rose from 0 to 1. Render <Block>.",
		]);
	});
});

describe("isTestFile", () => {
	it.each([
		"src/a.test.ts",
		"src/a.test.tsx",
		"src/a.spec.ts",
		"test/scenarios/x.int.spec.ts",
		"src/a.test.mjs",
		"packages/frontend/e2e/steps/x.ts",
		"e2e/x.ts",
	])("is true for %s", (file) => {
		expect(isTestFile(file)).toBe(true);
	});

	it.each([
		"src/latest/x.ts",
		"src/e2e-helpers.ts",
		"src/my-e2e/x.ts",
		"src/a.ts",
		"src/test.ts",
		"src/contest.ts",
	])("is false for %s", (file) => {
		expect(isTestFile(file)).toBe(false);
	});
});

describe("exempt", () => {
	it.each([
		"src/a.test.ts\tT1",
		"src/a.spec.ts\tT2",
		"test/x.int.spec.ts\tT3",
		"src/a.test.ts\tT12",
		"src/a.test.ts\tbiome-ignore",
		"packages/frontend/e2e/x.ts\tas-never",
	])("is true for the test file's %s", (fact) => {
		expect(exempt(fact)).toBe(true);
	});

	it.each([
		["a lint rule in a test file", "src/a.test.ts\tL3"],
		["a forbid rule in a test file", "src/a.test.ts\tagent-id-handmade"],
		["a T rule in a source file", "src/a.ts\tT1"],
		["a suppression in a source file", "src/a.ts\tbiome-ignore"],
		["a cast in a source file", "src/latest/x.ts\tas-never"],
		["a T-like name that is no T rule", "src/a.test.ts\tTx"],
		["a kernel row", `${KERNEL}\tkinds`],
	])("is false for %s", (_name, fact) => {
		expect(exempt(fact)).toBe(false);
	});
});

describe("held", () => {
	it("returns the non-exempt facts and drops a test file's T and text rules", () => {
		const facts = new Map([
			["src/a.test.ts\tT2", 4],
			["src/a.test.ts\tL3", 1],
			["src/a.ts\tas-never", 2],
			["e2e/x.ts\tbiome-ignore", 3],
		]);
		expect(held(facts)).toEqual([
			["src/a.test.ts\tL3", 1],
			["src/a.ts\tas-never", 2],
		]);
	});
});

describe("formatTsv, with test files", () => {
	it("omits a test file's exempt rows and keeps its lint rows", () => {
		const facts = new Map([
			["src/a.test.ts\tT2", 4],
			["src/a.test.ts\tL3", 1],
			["e2e/x.ts\tas-never", 3],
			["src/b.ts\tas-never", 2],
		]);
		expect(formatTsv(facts)).toBe(
			`${HEADER}
src/a.test.ts\tL3\t1
src/b.ts\tas-never\t2
`,
		);
	});
});

describe("compare, with test files", () => {
	it("says nothing about an exempt rise, new or listed", () => {
		const listed = new Map([["src/a.test.ts\tT2", 1]]);
		const actual = new Map([
			["src/a.test.ts\tT2", 5],
			["e2e/x.ts\tas-never", 2],
			["src/b.spec.ts\tbiome-ignore", 1],
		]);
		expect(compare(listed, actual)).toEqual([]);
	});

	it("says nothing about a stale exempt row", () => {
		const listed = new Map([
			["src/a.test.ts\tT2", 4],
			["e2e/x.ts\tas-never", 2],
		]);
		expect(compare(listed, new Map())).toEqual([]);
	});

	it("still names a test file's lint rise and a forbid rule's rise", () => {
		const actual = new Map([
			["src/a.test.ts\tL3", 1],
			["src/a.test.ts\tagent-id-handmade", 2],
		]);
		expect(
			compare(new Map(), actual, new Map([["agent-id-handmade", "Read it from the agent registry"]])),
		).toEqual([
			"src/a.test.ts: L3 rose from 0 to 1. Fix the new hit as its lint message says.",
			"src/a.test.ts: agent-id-handmade rose from 0 to 2. Read it from the agent registry.",
		]);
	});

	it("names a source file's text rule rise with the suppress-or-cast fix", () => {
		expect(compare(new Map(), new Map([["src/a.ts\tas-never", 1]]))).toEqual([
			"src/a.ts: as-never rose from 0 to 1. Fix the cause instead of suppressing or casting it.",
		]);
	});

	it("names a kernel rise with the kernel's fix", () => {
		expect(
			compare(new Map([[`${KERNEL}\tkinds`, 3]]), new Map([[`${KERNEL}\tkinds`, 4]])),
		).toEqual([`${KERNEL}: kinds rose from 3 to 4. ${KERNEL_FIX}.`]);
	});
});
