// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const version = "1.2.3";
const expectedDigest = "0".repeat(64);
const checks = {
	connect: "not-run",
	"tray-poll": "not-run",
	"notification-target": "not-run",
	"sse-reconnect": "not-run",
	relaunch: "not-run",
	"legacy-refusal": "not-run",
	disconnect: "not-run",
};

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "connect-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const stage = join(root, "stage");
	const staged = join(stage, `v${version}`);
	const out = join(root, "row.json");
	mkdirSync(staged, { recursive: true });
	return { stage, staged, out, evidence: join(root, "connect-evidence.json") };
}

function run({ stage, out }) {
	return spawnSync(
		process.execPath,
		[
			"scripts/proofs/connect.mjs",
			"--stage",
			stage,
			"--version",
			version,
			"--tag",
			"v1.2.3",
			"--channel",
			"stable",
			"--sums-sha256",
			expectedDigest,
			"--out",
			out,
		],
		{ encoding: "utf8", timeout: 10000 },
	);
}

test("missing SHA256SUMS reports staging evidence and writes no row", (t) => {
	const f = fixture(t);
	const file = join(f.staged, "SHA256SUMS");
	const message = `ENOENT: no such file or directory, open '${file}'`;
	const result = run(f);
	assert.equal(result.status, 1);
	assert.equal(result.stderr, `connect: ${message}\n`);
	assert.deepEqual(JSON.parse(readFileSync(f.evidence, "utf8")), {
		checks,
		notes: [`staging: ${message}`],
	});
	assert.equal(existsSync(f.out), false);
});

test("mismatched SHA256SUMS reports staging evidence and writes no row", (t) => {
	const f = fixture(t);
	writeFileSync(join(f.staged, "SHA256SUMS"), "");
	const message = `staged SHA256SUMS digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 != expected ${expectedDigest}`;
	const result = run(f);
	assert.equal(result.status, 1);
	assert.equal(result.stderr, `connect: ${message}\n`);
	assert.deepEqual(JSON.parse(readFileSync(f.evidence, "utf8")), {
		checks,
		notes: [`staging: ${message}`],
	});
	assert.equal(existsSync(f.out), false);
});
