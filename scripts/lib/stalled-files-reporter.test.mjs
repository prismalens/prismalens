// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	StalledFilesReporter,
	stalledFiles,
} from "./stalled-files-reporter.mjs";

const MIN = 60_000;
const file = (name) => ({ id: name, relativeModuleId: name });
const testIn = (module, name) => ({
	id: `${module.id}>${name}`,
	module,
	fullName: name,
});

function started(files) {
	const clock = { ms: 0 };
	const printed = [];
	const reporter = new StalledFilesReporter({
		quietMs: 3 * MIN,
		now: () => clock.ms,
		print: (text) => printed.push(text),
	});
	reporter.onTestRunStart(files);
	clearInterval(reporter.timer);
	return { clock, printed, reporter };
}

test("a quiet run names each file still running with its unfinished tests, and leaves out the finished ones (#1372)", () => {
	const [done, stuck, loading, waiting] = [
		"done.spec.ts",
		"stuck.spec.ts",
		"loading.spec.ts",
		"waiting.spec.ts",
	].map(file);
	const { clock, printed, reporter } = started([done, stuck, loading, waiting]);
	for (const f of [done, stuck, loading]) reporter.onTestModuleQueued(f);
	reporter.onTestModuleEnd(done);
	reporter.onTestCaseReady(testIn(stuck, "passes"));
	reporter.onTestCaseResult(testIn(stuck, "passes"));
	clock.ms = MIN;
	reporter.onTestCaseReady(testIn(stuck, "never ends"));

	clock.ms = 4 * MIN;
	reporter.check();

	assert.deepEqual(printed, [
		[
			"No test activity for 3 min: 1 of 4 files finished, 2 still running.",
			"  stuck.spec.ts (4 min): never ends",
			"  loading.spec.ts (4 min): no test in progress, so loading, in a hook or closing",
		].join("\n"),
	]);
});

test("a run that keeps finishing tests prints nothing, and a lasting quiet prints again after each 3 minutes", () => {
	const a = file("a.spec.ts");
	const { clock, printed, reporter } = started([a]);
	reporter.onTestModuleQueued(a);
	const [quick, slow] = [testIn(a, "quick"), testIn(a, "slow")];
	reporter.onTestCaseReady(quick);
	reporter.onTestCaseReady(slow);
	// Each finished test is the only activity in its stretch, so only it can restart the quiet time.
	clock.ms = 2 * MIN;
	reporter.onTestCaseResult(quick);
	clock.ms = 4 * MIN;
	reporter.check();
	reporter.onTestCaseResult(slow);
	clock.ms = 7 * MIN - 1;
	reporter.check();
	assert.deepEqual(printed, []);

	for (const at of [7, 8, 9, 10]) {
		clock.ms = at * MIN;
		reporter.check();
	}
	assert.deepEqual(
		printed.map((p) => p.split(":")[0]),
		["No test activity for 3 min", "No test activity for 6 min"],
	);
});

test("the plugin adds one reporter beside the ones a job names, whatever number of projects call it", () => {
	const vitest = {
		config: {
			reporters: [
				["default", {}],
				["blob", {}],
			],
		},
	};
	const plugin = stalledFiles();
	plugin.configureVitest({ vitest });
	stalledFiles().configureVitest({ vitest });
	assert.deepEqual(
		vitest.config.reporters.map((r) =>
			Array.isArray(r) ? r[0] : r.constructor.name,
		),
		["default", "blob", "StalledFilesReporter"],
	);
});
