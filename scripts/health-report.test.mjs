// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The weekly health report health.yml posts on the Repo health issue. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	artifactRows,
	docRows,
	nightlyRows,
	render,
	skippedTests,
} from "./health-report.mjs";

const PACK_LOG = [
	"Pack npm tarball\tGate\t2026-12-08T07:42:09.4957678Z   prismalens 5286078 bytes, 1540 files of our own (ceiling 5498843 bytes, 1544 files); upstream agent packages 2540151 bytes, 59 files, not budgeted",
	"Pack npm tarball\tGate\t2026-12-08T07:42:09.5039411Z   prismalens-launcher 27007 bytes, 7 files of our own (ceiling 29695 bytes, 7 files); upstream 0 bytes",
	"unrelated line 12 bytes, 3 files",
].join("\n");

test("artifactRows reads each measured artifact and its ceilings from a check-artifact log, bytes and files", () => {
	assert.deepEqual(artifactRows(PACK_LOG), [
		{ budget: "prismalens bytes", measured: 5286078, ceiling: 5498843 },
		{ budget: "prismalens files", measured: 1540, ceiling: 1544 },
		{ budget: "prismalens-launcher bytes", measured: 27007, ceiling: 29695 },
		{ budget: "prismalens-launcher files", measured: 7, ceiling: 7 },
	]);
});

test("docRows measures every doc budget from the word counts", () => {
	assert.deepEqual(
		docRows({ "README.md": 100, "AGENTS.md": 50 }, (f) =>
			f === "README.md" ? 99 : 20,
		),
		[
			{ budget: "README.md words", measured: 99, ceiling: 100 },
			{ budget: "AGENTS.md words", measured: 20, ceiling: 50 },
		],
	);
});

test("nightlyRows counts failed nights per job, most failures first", () => {
	assert.deepEqual(
		nightlyRows([
			{ conclusion: "failure", failed: ["Live: intake", "Proofs / Agents"] },
			{ conclusion: "success", failed: [] },
			{ conclusion: "failure", failed: ["Proofs / Agents"] },
		]),
		{
			nights: 3,
			red: 2,
			jobs: [
				["Proofs / Agents", 2],
				["Live: intake", 1],
			],
		},
	);
});

test("skippedTests finds skip, fixme and quarantine by file and line, and ignores other text", () => {
	assert.deepEqual(
		skippedTests([
			{
				file: "a.spec.ts",
				text: 'test("x", () => {});\ntest.skip("y", () => {});\nit.fixme("z")\n',
			},
			{
				file: "b.test.ts",
				text: 'test("w @quarantine #12", () => {});\n// the skip( word\n',
			},
		]),
		[
			'a.spec.ts:2 test.skip("y", () => {});',
			'a.spec.ts:3 it.fixme("z")',
			'b.test.ts:1 test("w @quarantine #12", () => {});',
		],
	);
});

test("render puts every red budget, any under 1% headroom, red nights, reruns, skips and drift under Needs action", () => {
	const md = render({
		window: "2026-12-01 to 2026-12-08",
		budgets: [
			{ budget: "prismalens files", measured: 1540, ceiling: 1544 },
			{ budget: "launcher bytes", measured: 31000, ceiling: 29695 },
			{ budget: "README.md words", measured: 50, ceiling: 100 },
		],
		nightly: { nights: 7, red: 1, jobs: [["Live: intake", 1]] },
		reruns: [
			{ name: "CI 101", url: "https://x/101", failed: ["E2E / shard 3"] },
		],
		skipped: ['a.spec.ts:2 test.skip("y")'],
		drift: ['repo topics drift from .github/positioning.json: extra "sre"'],
	});
	assert.equal(
		md,
		[
			"## Health, 2026-12-01 to 2026-12-08",
			"",
			"### Needs action",
			"- Budget launcher bytes over: 31000 of 29695",
			"- Budget prismalens files under 1% headroom: 1540 of 1544 (0.26%)",
			"- Nightly red 1 of 7 nights",
			"- 1 run passed only on a rerun",
			"- 1 test skipped by name",
			'- repo topics drift from .github/positioning.json: extra "sre"',
			"",
			"### Nightly (last 7)",
			"| Job | Red nights |",
			"| --- | --- |",
			"| Live: intake | 1 |",
			"",
			"### Budgets, least headroom first",
			"| Budget | Measured | Ceiling | Headroom |",
			"| --- | --- | --- | --- |",
			"| launcher bytes | 31000 | 29695 | -4.39% |",
			"| prismalens files | 1540 | 1544 | 0.26% |",
			"| README.md words | 50 | 100 | 50.00% |",
			"",
			"### Reruns",
			"- [CI 101](https://x/101): first attempt failed E2E / shard 3",
			"",
			"### Skipped by name",
			'- a.spec.ts:2 test.skip("y")',
			"",
		].join("\n"),
	);
});

test("render says so when nothing needs action", () => {
	const md = render({
		window: "w",
		budgets: [{ budget: "x words", measured: 1, ceiling: 100 }],
		nightly: { nights: 7, red: 0, jobs: [] },
		reruns: [],
		skipped: [],
		drift: [],
	});
	assert.match(md, /### Needs action\nNothing\.\n/);
	assert.match(md, /### Reruns\nNone\.\n/);
	assert.match(md, /### Skipped by name\nNone\.\n/);
});
