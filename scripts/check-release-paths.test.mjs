// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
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
				// A fixture's lines must not reach the CI job's summary.
				env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
			},
		);
}

// `big.bin` counts as a file, so `files: 104` is 105 files in the app.
const FILES = (n, ceiling, baseline, change) =>
	`${n} files, ceiling ${ceiling}, baseline ${baseline} (${change} vs baseline)`;
const HINT = (unit) =>
	`below the baseline: lower the desktop ${unit} baseline in scripts/artifact-budgets.json`;
const out = (r) => r.stdout.trimEnd().split(/\r?\n/);

test("above --base-files and at --max-files: a ::warning:: line with the change, and it passes", () => {
	const r = checker({ files: 104 })(
		"--max-files",
		"105",
		"--base-files",
		"100",
	);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.ok(
		out(r).includes(`::warning::${FILES(105, 105, 100, "+5 files")}`),
		r.stdout,
	);
	assert.equal(out(r).at(-1), "ok");
	assert.equal(r.stderr, "");
});

test("one file over --max-files fails on stderr with the exact ::error:: line", () => {
	const r = checker({ files: 104 })("--max-files", "104");
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.equal(
		r.stderr.trim(),
		`::error::over the ceiling: ${FILES(105, 104, 104, "+1 files")}`,
	);
	assert.doesNotMatch(r.stdout, /::warning::/);
});

test("below the baseline: the line prints plainly with how to lower it", () => {
	const r = checker({ files: 99 })("--max-files", "105");
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.deepEqual(out(r).slice(1), [
		FILES(100, 105, 105, "-5 files"),
		HINT("files"),
		"ok",
	]);
});

test("unpacked size above --base-mb warns, and one byte over --max-mb fails", () => {
	const warned = checker({ files: 0, size: 1_040_000 })(
		"--max-mb",
		"2",
		"--base-mb",
		"1",
	);
	assert.equal(warned.status, 0, warned.stdout + warned.stderr);
	assert.ok(
		out(warned).includes(
			"::warning::1.0 MB unpacked, ceiling 2 MB, baseline 1 MB (+40.0 KB vs baseline)",
		),
		warned.stdout,
	);
	const past = checker({ files: 0, size: 1_000_001 })("--max-mb", "1");
	assert.equal(past.status, 1, past.stdout + past.stderr);
	assert.equal(
		past.stderr.trim(),
		"::error::over the ceiling: 1.0 MB unpacked, ceiling 1 MB, baseline 1 MB (+1 B vs baseline)",
	);
});
