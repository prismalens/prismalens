// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A focused e2e dispatch fails when its legs' reports hold no test besides the setups. */
import assert from "node:assert/strict";
import { test } from "node:test";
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
