// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { growthProblems } from "./growth.ts";

const RATCHET = "apps/web/registry.ratchet.tsv";
const base = {
	ratchet: RATCHET,
	baseTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\n",
};
const undo = (p: string) => `${p}. Fix: undo it.`;
const fix = (p: string) => `${p}. Fix it in the code; the count only falls.`;

describe("the growth check", () => {
	it("passes a PR that only lowers counts", () => {
		expect(
			growthProblems({
				...base,
				headTsv: "a.ts\tL3\t1\nkernel\tkinds\t3\n",
			}),
		).toEqual([]);
	});

	it("passes a new kind, closed set and object kind", () => {
		expect(
			growthProblems({
				...base,
				headTsv:
					"a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tclosed-sets\t1\nkernel\tkinds\t4\nkernel\tobject-kinds\t1\n",
			}),
		).toEqual([]);
	});

	it("fails a raised ratchet count and a new row in the code", () => {
		expect(
			growthProblems({
				...base,
				headTsv: "a.ts\tL3\t3\nb.ts\tas-never\t1\nc.ts\tL5\t1\nkernel\tkinds\t3\n",
			}),
		).toEqual([
			fix(`a.ts L3 rose from 2 to 3 in ${RATCHET}`),
			fix(`c.ts L5 rose from 0 to 1 in ${RATCHET}`),
		]);
	});

	it("refuses a head ratchet whose duplicate record hides a raised count, with the undo fix", () => {
		expect(
			growthProblems({
				...base,
				headTsv: "a.ts\tL3\t3\na.ts\tL3\t1\n",
			}),
		).toEqual([
			undo(`${RATCHET}: ratchet lists a.ts L3 twice`),
			undo(`${RATCHET}: ratchet lines are not sorted`),
		]);
	});

	it("refuses a ratchet removed from the head, with the undo fix", () => {
		expect(growthProblems({ ...base, headTsv: "" })).toEqual([
			undo(`${RATCHET} was removed`),
		]);
	});

	describe("a test file's exempt rows", () => {
		it("never fail a PR that raises them", () => {
			const headTsv =
				"a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\nsrc/x.test.ts\tT2\t9\nsrc/x.test.ts\tbiome-ignore\t4\ntest/e2e/y.ts\tas-never\t2\n"
					.split("\n")
					.filter(Boolean)
					.sort()
					.join("\n");
			expect(growthProblems({ ...base, headTsv })).toEqual([]);
		});

		it("still fail a raised lint row and a raised forbid row of a test file", () => {
			expect(
				growthProblems({
					...base,
					headTsv: "a.ts\tL3\t2\nb.ts\tas-never\t1\nkernel\tkinds\t3\nsrc/x.test.ts\tL3\t1\nsrc/x.test.ts\tagent-id-handmade\t2\n",
				}),
			).toEqual([
				fix(`src/x.test.ts L3 rose from 0 to 1 in ${RATCHET}`),
				fix(`src/x.test.ts agent-id-handmade rose from 0 to 2 in ${RATCHET}`),
			]);
		});
	});

	it("lists the undo problems first, then the code fixes", () => {
		expect(
			growthProblems({
				...base,
				headTsv: "a.ts\tL3\t3\na.ts\tL3\t1\nc.ts\tL5\t1\nkernel\tkinds\t4\n",
			}),
		).toEqual([
			undo(`${RATCHET}: ratchet lists a.ts L3 twice`),
			undo(`${RATCHET}: ratchet lines are not sorted`),
			fix(`c.ts L5 rose from 0 to 1 in ${RATCHET}`),
		]);
	});

	describe("a nested budget file", () => {
		const path = "scripts/artifact-budgets.json";
		const was = JSON.stringify({ "//": "note", "linux-x64": { bytes: 100, files: 5 } });
		const check = (head: unknown) =>
			growthProblems({
				...base,
				headTsv: base.baseTsv,
				budgets: [{ path, base: was, head: JSON.stringify(head) }],
			});

		it("fails a raised nested budget by its key path in the code", () => {
			const raised = { "linux-x64": { bytes: 101, files: 5 } };
			const expected = [fix(`linux-x64.bytes rose from 100 to 101 in ${path}`)];
			expect(check(raised)).toEqual(expected);
		});

		it("lets a nested budget fall", () => {
			expect(check({ "linux-x64": { bytes: 90, files: 5 } })).toEqual([]);
		});

		it("names a new nested budget and a removed one with the undo fix", () => {
			const head = { "linux-x64": { bytes: 100 }, "linux-arm64": { bytes: 7 } };
			const expected = [
				undo(`linux-arm64.bytes is a new budget in ${path}`),
				undo(`linux-x64.files was removed from ${path}`),
			];
			expect(check(head)).toEqual(expected);
		});

		it("a literal dotted key cannot hide a raised nested budget of the same name", () => {
			expect(
				growthProblems({
					...base,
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

	});

	it("lets an owed ledger only shrink: a row may lose fields or leave, never be added or re-fingerprinted", () => {
		const OWED = "apps/web/registry.owed.tsv";
		const owedBase = "# kind\tid\tprint\tfields\nsurface\ta.card\taaaaaaaaaaaa\tdata,why\nsurface\tb.card\tbbbbbbbbbbbb\tdata\n";
		const run = (head: string) =>
			growthProblems({
				...base,
				headTsv: base.baseTsv,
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
	});

	it("fails every row of an owed ledger the base has none of", () => {
		const OWED = "apps/web/registry.owed.tsv";
		expect(
			growthProblems({
				...base,
				headTsv: base.baseTsv,
				owed: { path: OWED, base: "", head: "surface\ta.card\taaaaaaaaaaaa\tdata\n" },
			}),
		).toEqual([
			`surface a.card is a new row in ${OWED}. Fix: fill the entry's facts; rows only leave the ledger.`,
		]);
	});
});
