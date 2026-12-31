// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What `pnpm audit --json` output means to dependency-audit.yml: pnpm exits 1 both for
// high/critical advisories and for an audit endpoint failure, so only the report's counts decide.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { auditVerdict } from "./audit-verdict.mjs";

const script = fileURLToPath(new URL("./audit-verdict.mjs", import.meta.url));

const report = (high, critical) =>
	JSON.stringify({
		actions: [],
		advisories: {},
		muted: [],
		metadata: {
			vulnerabilities: { info: 0, low: 1, moderate: 6, high, critical },
			dependencies: 1691,
			devDependencies: 0,
			optionalDependencies: 0,
			totalDependencies: 1691,
		},
	});

test("a report with high advisories is advisories with both counts", () => {
	assert.deepEqual(auditVerdict(report(44, 0)), {
		state: "advisories",
		high: 44,
		critical: 0,
	});
});

test("a report with only critical advisories is advisories", () => {
	assert.deepEqual(auditVerdict(report(0, 2)), {
		state: "advisories",
		high: 0,
		critical: 2,
	});
});

test("a report with no high or critical advisories is clean", () => {
	assert.deepEqual(auditVerdict(report(0, 0)), {
		state: "clean",
		high: 0,
		critical: 0,
	});
});

test("an endpoint failure is error, not advisories", () => {
	const failure = JSON.stringify({
		error: {
			code: "ECONNREFUSED",
			message:
				"request to http://127.0.0.1:9/-/npm/v1/security/audits failed, reason: connect ECONNREFUSED 127.0.0.1:9",
		},
	});
	assert.deepEqual(auditVerdict(failure), {
		state: "error",
		high: 0,
		critical: 0,
	});
});

test("non-JSON output is error", () => {
	assert.deepEqual(
		auditVerdict(
			"ERR_PNPM_AUDIT_BAD_RESPONSE The audit endpoint responded with 500",
		),
		{ state: "error", high: 0, critical: 0 },
	);
});

test("empty output is error", () => {
	assert.deepEqual(auditVerdict(""), { state: "error", high: 0, critical: 0 });
});

test("the CLI prints error for a missing file", () => {
	const out = execFileSync(
		process.execPath,
		[script, join(import.meta.dirname, "no-such-audit.json")],
		{ encoding: "utf8" },
	);
	assert.equal(out.trim(), "error");
});
