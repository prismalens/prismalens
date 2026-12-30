// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The weekly health report health.yml posts on the Repo health issue. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import {
	artifactRows,
	desktopRows,
	docRows,
	failedFirst,
	nightlyRows,
	render,
	skippedTests,
} from "./health-report.mjs";

const PACK_LOG = [
	"Pack npm tarball\tGate\t2026-12-08T07:42:09.4957678Z   prismalens: 5286078 bytes, reference 5498843 (-212.8 KB vs baseline)",
	"Pack npm tarball\tGate\t2026-12-08T07:42:09.5039411Z   prismalens: 1600 files, reference 1549 (+51 files vs baseline)",
	"unrelated line 12 bytes, 3 files",
].join("\n");

test("artifactRows reads each measured artifact and its reference from a check-artifact log, bytes and files", () => {
	assert.deepEqual(artifactRows(PACK_LOG), [
		{ name: "prismalens bytes", measured: 5286078, reference: 5498843 },
		{ name: "prismalens files", measured: 1600, reference: 1549 },
	]);
});

test("desktopRows reads each unpacked app's size and file count against its reference, keyed as artifact-sizes.json is", () => {
	assert.deepEqual(
		desktopRows(
			[
				"2026-12-08T07:34:25.3146200Z mac-arm64: 297 files (reference 301), 466.6 MB (reference 487); longest entry 158 chars: x",
				"2026-12-08T07:36:01.7567996Z win-unpacked: 95 files (reference 102), 574.6 MB (reference 579); longest entry 143 chars: x",
				"2026-12-08T07:32:03.7724581Z linux-unpacked: 87 files (reference 87), 487.4 MB (reference 488.4647); longest entry 129 chars: x",
				"2026-12-08T07:32:03.7724581Z 487.4 MB unpacked, reference 488.4647 MB",
			].join("\n"),
		),
		[
			{ name: "desktop-macOS MB", measured: 466.6, reference: 487 },
			{ name: "desktop-macOS files", measured: 297, reference: 301 },
			{ name: "desktop-Windows MB", measured: 574.6, reference: 579 },
			{ name: "desktop-Windows files", measured: 95, reference: 102 },
			{ name: "desktop-Linux MB", measured: 487.4, reference: 488.4647 },
			{ name: "desktop-Linux files", measured: 87, reference: 87 },
		],
	);
});

test("render shows each size's change against its reference and never puts growth under Needs action", () => {
	const md = render({
		window: "w",
		budgets: [],
		sizes: [{ name: "app bytes", measured: 300, reference: 100 }],
		nightly: nightlyRows([]),
		reruns: [],
		skipped: [],
		drift: [],
	});
	assert.ok(md.includes("### Needs action\nNothing."), md);
	assert.ok(md.includes("| app bytes | 300 | 100 | 200.00% |"), md);
});

test("failedFirst keeps a rerun whose first attempt failed or timed out, and drops one whose first attempt passed or was cancelled", () => {
	const first = { 1: "failure", 2: "success", 3: "timed_out", 4: "cancelled" };
	assert.deepEqual(
		failedFirst(
			[{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
			(id) => first[id],
		),
		[{ id: 1 }, { id: 3 }],
	);
});

test("the health workflow's report step runs under bash, whose pipefail keeps a failed report red through tee", () => {
	const doc = parse(
		readFileSync(
			new URL("../.github/workflows/health.yml", import.meta.url),
			"utf8",
		),
	);
	const step = doc.jobs.report.steps.find((s) => s.run?.includes("| tee"));
	assert.equal(step.shell, "bash");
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

test("skippedTests ignores skip and quarantine text inside strings and comments", () => {
	const text = [
		"const FIXTURE = `",
		'	test.skip("quoted", () => {});',
		'	test("quoted @quarantine #1", () => {});',
		"`;",
		"// test.fixme() in a comment",
		'const line = "it.skip(1)";',
		'test.describe.skip("real", () => {});',
		'test("tagged", { tag: "@quarantine" }, () => {});',
	].join("\n");
	assert.deepEqual(skippedTests([{ file: "c.spec.ts", text }]), [
		'c.spec.ts:7 test.describe.skip("real", () => {});',
		'c.spec.ts:8 test("tagged", { tag: "@quarantine" }, () => {});',
	]);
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
