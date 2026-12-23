// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { labelProblems } from "./label.ts";

const RATCHET = "packages/frontend/registry.ratchet.tsv";
const base = {
	protectedPaths: ["packages/@prismalens/registry/", "biome.json"],
	ratchet: RATCHET,
	baseTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\n",
	labels: [] as string[],
	label: "registry-approved",
};
const approved = ["registry-approved"];
const ask = (p: string) =>
	`${p}. Fix: undo it, or ask the operator to add the "registry-approved" label.`;
const undo = (p: string) => `${p}. Fix: undo it.`;
const fix = (p: string) => `${p}. Fix it in the code; the count only falls.`;

describe("the operator's label check", () => {
	it("passes a PR that only lowers counts and touches no guard path", () => {
		expect(
			labelProblems({
				...base,
				changed: [RATCHET, "packages/frontend/src/x.tsx"],
				headTsv: "a.ts\tL3\t1\nkernel\tkinds\t3\n",
			}),
		).toEqual([]);
	});

	it("asks for the label on each guard path touched and a kernel count raised", () => {
		expect(
			labelProblems({
				...base,
				changed: ["biome.json", "packages/@prismalens/registry/src/kind.ts", "packages/@prismalens/registry-other/x.ts"],
				headTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t4\n",
			}),
		).toEqual([
			ask("biome.json is a registry guard path"),
			ask("packages/@prismalens/registry/src/kind.ts is a registry guard path"),
			ask(`kernel kinds rose from 3 to 4 in ${RATCHET}`),
		]);
	});

	it("fails a raised ratchet count and a new row in the code, never asking for the label", () => {
		expect(
			labelProblems({
				...base,
				changed: [RATCHET],
				headTsv: "a.ts\tL3\t3\nb.ts\tas-never\t1\nc.ts\tL5\t1\nkernel\tkinds\t3\n",
			}),
		).toEqual([
			fix(`a.ts L3 rose from 2 to 3 in ${RATCHET}`),
			fix(`c.ts L5 rose from 0 to 1 in ${RATCHET}`),
		]);
	});

	it("refuses a head ratchet whose duplicate record hides a raised count, with the undo fix", () => {
		expect(
			labelProblems({
				...base,
				changed: [RATCHET],
				headTsv: "a.ts\tL3\t3\na.ts\tL3\t1\n",
			}),
		).toEqual([
			undo(`${RATCHET}: ratchet lists a.ts L3 twice`),
			undo(`${RATCHET}: ratchet lines are not sorted`),
		]);
	});

	it("refuses a ratchet removed from the head, with the undo fix", () => {
		expect(labelProblems({ ...base, changed: [RATCHET], headTsv: "" })).toEqual([
			undo(`${RATCHET} was removed`),
		]);
	});

	describe("with the operator's label on", () => {
		it("waives a guard path and a kernel count", () => {
			expect(
				labelProblems({
					...base,
					labels: approved,
					changed: ["biome.json"],
					headTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t4\n",
				}),
			).toEqual([]);
		});

		it("still fails a raised count in the code", () => {
			expect(
				labelProblems({
					...base,
					labels: approved,
					changed: [RATCHET],
					headTsv: "a.ts\tL3\t3\nb.ts\tas-never\t1\nkernel\tkinds\t3\n",
				}),
			).toEqual([fix(`a.ts L3 rose from 2 to 3 in ${RATCHET}`)]);
		});

		it("still fails a corrupt ratchet and a removed one with the undo fix", () => {
			expect(
				labelProblems({
					...base,
					labels: approved,
					changed: [RATCHET],
					headTsv: "b.ts\tas-never\t1\na.ts\tL3\t1\n",
				}),
			).toEqual([undo(`${RATCHET}: ratchet lines are not sorted`)]);
			expect(
				labelProblems({ ...base, labels: approved, changed: [RATCHET], headTsv: "" }),
			).toEqual([undo(`${RATCHET} was removed`)]);
		});
	});

	describe("a test file's exempt rows", () => {
		it("never fail a PR that raises them, label or not", () => {
			const headTsv =
				"a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\nsrc/x.test.ts\tT2\t9\nsrc/x.test.ts\tbiome-ignore\t4\ntest/e2e/y.ts\tas-never\t2\n"
					.split("\n")
					.filter(Boolean)
					.sort()
					.join("\n");
			for (const labels of [[], approved])
				expect(labelProblems({ ...base, labels, changed: [RATCHET], headTsv })).toEqual([]);
		});

		it("still fail a raised lint row and a raised forbid row of a test file", () => {
			expect(
				labelProblems({
					...base,
					changed: [RATCHET],
					headTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\nsrc/x.test.ts\tL3\t1\nsrc/x.test.ts\tagent-id-handmade\t2\n",
				}),
			).toEqual([
				fix(`src/x.test.ts L3 rose from 0 to 1 in ${RATCHET}`),
				fix(`src/x.test.ts agent-id-handmade rose from 0 to 2 in ${RATCHET}`),
			]);
		});
	});

	it("lists the label's waivable problems first, then the undo ones, then the code fixes", () => {
		expect(
			labelProblems({
				...base,
				changed: ["biome.json", RATCHET],
				headTsv: "a.ts\tL3\t3\na.ts\tL3\t1\nkernel\tkinds\t4\n",
			}),
		).toEqual([
			ask("biome.json is a registry guard path"),
			ask(`kernel kinds rose from 3 to 4 in ${RATCHET}`),
			undo(`${RATCHET}: ratchet lists a.ts L3 twice`),
			undo(`${RATCHET}: ratchet lines are not sorted`),
		]);
	});

	describe("a nested budget file", () => {
		const path = "scripts/artifact-budgets.json";
		const was = JSON.stringify({ "//": "note", "linux-x64": { bytes: 100, files: 5 } });
		const check = (head: unknown, labels: string[] = []) =>
			labelProblems({
				...base,
				labels,
				changed: [path],
				headTsv: base.baseTsv,
				budgets: [{ path, base: was, head: JSON.stringify(head) }],
			});

		it("fails a raised nested budget by its key path in the code, label or not", () => {
			const raised = { "linux-x64": { bytes: 101, files: 5 } };
			const expected = [fix(`linux-x64.bytes rose from 100 to 101 in ${path}`)];
			expect(check(raised)).toEqual(expected);
			expect(check(raised, approved)).toEqual(expected);
		});

		it("lets a nested budget fall without the label", () => {
			expect(check({ "linux-x64": { bytes: 90, files: 5 } })).toEqual([]);
		});

		it("names a new nested budget and a removed one with the undo fix, label or not", () => {
			const head = { "linux-x64": { bytes: 100 }, "linux-arm64": { bytes: 7 } };
			const expected = [
				undo(`linux-arm64.bytes is a new budget in ${path}`),
				undo(`linux-x64.files was removed from ${path}`),
			];
			expect(check(head)).toEqual(expected);
			expect(check(head, approved)).toEqual(expected);
		});

		it("a literal dotted key cannot hide a raised nested budget of the same name", () => {
			expect(
				labelProblems({
					...base,
					changed: [path],
					headTsv: base.baseTsv,
					budgets: [
						{
							path,
							base: JSON.stringify({ "linux-x64": { bytes: 100 } }),
							head: JSON.stringify({
								"linux-x64": { bytes: 101 },
								"linux-x64.bytes": 100,
							}),
						},
					],
				}),
			).toEqual([
				undo(`linux-x64.bytes is a new budget in ${path}`),
				fix(`linux-x64.bytes rose from 100 to 101 in ${path}`),
			]);
		});

		it("keeps the budget file itself out of the guard paths", () => {
			expect(
				labelProblems({
					...base,
					protectedPaths: ["scripts/"],
					changed: [path],
					headTsv: base.baseTsv,
					budgets: [{ path, base: was, head: was }],
				}),
			).toEqual([]);
		});
	});

	it("lets an owed ledger only shrink: a row may lose fields or leave, never be added or re-fingerprinted", () => {
		const OWED = "packages/frontend/registry.owed.tsv";
		const owedBase = "# kind\tid\tprint\tfields\nsurface\ta.card\taaaaaaaaaaaa\tdata,why\nsurface\tb.card\tbbbbbbbbbbbb\tdata\n";
		const run = (head: string, labels: string[] = []) =>
			labelProblems({
				...base,
				protectedPaths: [...base.protectedPaths, OWED],
				changed: [OWED],
				headTsv: base.baseTsv,
				labels,
				owed: { path: OWED, base: owedBase, head },
			});
		expect(run("surface\ta.card\taaaaaaaaaaaa\tdata\n")).toEqual([]);
		const grown =
			"surface\ta.card\tcccccccccccc\tdata,why\nsurface\tb.card\tbbbbbbbbbbbb\tdata,tests\nsurface\tnew.card\tdddddddddddd\tdata\n";
		const problems = [
			`surface a.card changed its fingerprint in ${OWED}`,
			`surface b.card owes tests, which it did not owe before, in ${OWED}`,
			`surface new.card is a new row in ${OWED}`,
		].map((p) => `${p}. Fix: fill the entry's facts; rows only leave the ledger.`);
		expect(run(grown)).toEqual(problems);
		expect(run(grown, approved)).toEqual(problems);
	});

	it("asks for the label to start an owed ledger the base does not have", () => {
		const OWED = "packages/frontend/registry.owed.tsv";
		const start = (labels: string[]) =>
			labelProblems({
				...base,
				changed: [OWED],
				headTsv: base.baseTsv,
				labels,
				owed: { path: OWED, base: "", head: "surface\ta.card\taaaaaaaaaaaa\tdata\n" },
			});
		expect(start([])).toEqual([ask(`${OWED} starts with 1 row`)]);
		expect(start(approved)).toEqual([]);
	});
});
