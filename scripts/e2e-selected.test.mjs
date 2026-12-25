// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A focused e2e dispatch fails when its legs' reports hold no test besides the setups. */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { selected } from "./e2e-selected.mjs";

const report = (...projects) => ({
	suites: [
		{
			specs: [],
			suites: [
				{
					specs: projects.map((projectName) => ({
						tests: [{ projectName }],
					})),
				},
			],
		},
	],
});

test("selected counts nested tests across reports and leaves out the pair setup", () => {
	assert.equal(
		selected([report("pair", "chromium"), report(), report("basic-journeys")]),
		2,
	);
	assert.equal(selected([report("pair"), { suites: [] }]), 0);
});

const run = (/** @type {Record<string, object>} */ reports) => {
	const dir = mkdtempSync(join(tmpdir(), "e2e-selected-"));
	for (const [leg, body] of Object.entries(reports)) {
		mkdirSync(join(dir, leg));
		writeFileSync(join(dir, leg, "playwright.json"), JSON.stringify(body));
	}
	const out = spawnSync(
		process.execPath,
		[fileURLToPath(new URL("./e2e-selected.mjs", import.meta.url)), dir],
		{ encoding: "utf8" },
	);
	rmSync(dir, { recursive: true });
	return [out.status, out.stdout.trim(), out.stderr.trim()];
};

test("the check exits 1 when the legs' reports select no test, and 0 on a Windows leg's alone", () => {
	assert.deepEqual(run({ "focused-linux-1": report("pair") }), [
		1,
		"0 tests selected in 1 reports",
		"::error::the specs and grep inputs selected no test",
	]);
	assert.deepEqual(run({ "focused-windows-2": report("basic-journeys") }), [
		0,
		"1 tests selected in 1 reports",
		"",
	]);
});

test("a focused dispatch runs the check after the Linux, Windows and macOS jobs, on the reports each uploads", () => {
	const { jobs } = parse(
		readFileSync(
			new URL("../.github/workflows/e2e-browser.yml", import.meta.url),
			"utf8",
		),
	);
	const focused = "inputs.specs != '' || inputs.grep != ''";
	const when = `\${{ !cancelled() && (${focused}) }}`;
	assert.deepEqual(jobs.focused.needs, ["e2e", "e2e-windows", "e2e-macos"]);
	assert.equal(jobs.focused.if, when);
	assert.equal(
		jobs.focused.steps.at(-1).run,
		'node scripts/e2e-selected.mjs "$RUNNER_TEMP/focused"',
	);
	const download = jobs.focused.steps.find((s) => s.with?.pattern);
	assert.equal(download.with.pattern, "focused-*");
	const uploads = ["e2e", "e2e-windows", "e2e-macos"].map((id) => {
		const step = jobs[id].steps.find((s) =>
			s.with?.name?.startsWith("focused-"),
		);
		return [step.if, step.with.name, step.with.path];
	});
	assert.deepEqual(uploads, [
		[
			when,
			"focused-linux-${{ matrix.shard }}",
			"${{ runner.temp }}/playwright-*.json",
		],
		[
			when,
			"focused-windows-${{ matrix.shard }}",
			"${{ runner.temp }}/playwright-windows.json",
		],
		[
			when,
			"focused-macos-${{ matrix.shard }}",
			"${{ runner.temp }}/playwright-macos.json",
		],
	]);
});
