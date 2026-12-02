// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const made = [];
after(() => {
	for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/**
 * The desktop checker walks `../release` beside its own file, so it runs from a copy in a
 * scratch tree: `packages/desktop/scripts/` and `scripts/lib/budget-verdict.mjs` as in the repo.
 */
function checker({ files, size = 1 }) {
	const root = mkdtempSync(join(tmpdir(), "check-release-paths-"));
	made.push(root);
	const scripts = join(root, "packages", "desktop", "scripts");
	mkdirSync(scripts, { recursive: true });
	mkdirSync(join(root, "scripts", "lib"), { recursive: true });
	copyFileSync(
		here("../packages/desktop/scripts/check-release-paths.mjs"),
		join(scripts, "check-release-paths.mjs"),
	);
	copyFileSync(
		here("./lib/budget-verdict.mjs"),
		join(root, "scripts", "lib", "budget-verdict.mjs"),
	);
	const app = join(root, "packages", "desktop", "release", "app");
	mkdirSync(app, { recursive: true });
	for (let i = 0; i < files; i++) writeFileSync(join(app, `f${i}.txt`), "");
	// Every byte of the unpacked size sits in one file.
	writeFileSync(join(app, "big.bin"), Buffer.alloc(size));
	return (...args) =>
		spawnSync(
			process.execPath,
			[join(scripts, "check-release-paths.mjs"), ...args],
			{
				encoding: "utf8",
			},
		);
}

// `big.bin` counts as a file, so `files: 104` is 105 files in the app.
const FILES = (n, max) => `${n} files is over the budget of ${max}`;
const WITHIN = ", within the 5% PR tolerance";

test("--pr: a file count 5% over its budget prints a ::warning:: line and passes", () => {
	const r = checker({ files: 104 })("--max-files", "100", "--pr");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.ok(
		r.stdout.split("\n").includes(`::warning::${FILES(105, 100)}${WITHIN}`),
		r.stdout,
	);
	assert.equal(r.stdout.trimEnd().split("\n").at(-1), "ok");
	assert.doesNotMatch(r.stderr, /::error::/);
});

test("without --pr: the same app fails on stderr with the exact ::error:: line", () => {
	const r = checker({ files: 104 })("--max-files", "100");
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.equal(r.stderr.trim(), `::error::${FILES(105, 100)}`);
	assert.doesNotMatch(r.stdout, /::warning::/);
});

test("--pr: one file past the 5% tolerance fails with the ::error:: line and no warning", () => {
	const r = checker({ files: 105 })("--max-files", "100", "--pr");
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.equal(r.stderr.trim(), `::error::${FILES(106, 100)}`);
	assert.doesNotMatch(r.stdout, /::warning::/);
});

test("--pr: a file count exactly at its budget prints neither a warning nor an error", () => {
	const r = checker({ files: 99 })("--max-files", "100", "--pr");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.doesNotMatch(r.stdout, /::warning::/);
	assert.equal(r.stderr, "");
});

test("--pr: unpacked size within 5% over --max-mb warns, and past it fails", () => {
	const warned = checker({ files: 0, size: 1_040_000 })(
		"--max-mb",
		"1",
		"--pr",
	);
	assert.equal(warned.status, 0, warned.stdout + warned.stderr);
	assert.ok(
		warned.stdout
			.split("\n")
			.includes(
				`::warning::1.0 MB unpacked is over the budget of 1 MB${WITHIN}`,
			),
		warned.stdout,
	);
	const past = checker({ files: 0, size: 1_050_001 })("--max-mb", "1", "--pr");
	assert.equal(past.status, 1, past.stdout + past.stderr);
	assert.equal(
		past.stderr.trim(),
		"::error::1.1 MB unpacked is over the budget of 1 MB",
	);
});

test("without --pr: unpacked size one byte over --max-mb fails", () => {
	const r = checker({ files: 0, size: 1_000_001 })("--max-mb", "1");
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.equal(
		r.stderr.trim(),
		"::error::1.0 MB unpacked is over the budget of 1 MB",
	);
});
