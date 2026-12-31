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
 * scratch tree: `apps/desktop/scripts/` and `scripts/lib/budget-verdict.mjs` as in the repo.
 */
function checker({ files, size = 1, prebuild }) {
	const root = mkdtempSync(join(tmpdir(), "check-release-paths-"));
	made.push(root);
	const scripts = join(root, "apps", "desktop", "scripts");
	mkdirSync(scripts, { recursive: true });
	mkdirSync(join(root, "scripts", "lib"), { recursive: true });
	copyFileSync(
		here("../apps/desktop/scripts/check-release-paths.mjs"),
		join(scripts, "check-release-paths.mjs"),
	);
	copyFileSync(
		here("./lib/budget-verdict.mjs"),
		join(root, "scripts", "lib", "budget-verdict.mjs"),
	);
	const app = join(root, "apps", "desktop", "release", "app");
	mkdirSync(app, { recursive: true });
	for (let i = 0; i < files; i++) writeFileSync(join(app, `f${i}.txt`), "");
	// Every byte of the unpacked size sits in one file.
	writeFileSync(join(app, "big.bin"), Buffer.alloc(size));
	if (prebuild) {
		mkdirSync(join(app, "prebuilds", prebuild), { recursive: true });
		writeFileSync(join(app, "prebuilds", prebuild, "a.node"), "x");
	}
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
const FILES = (n, reference, change) =>
	`${n} files, reference ${reference} (${change} vs baseline)`;
const out = (r) => r.stdout.trimEnd().split(/\r?\n/);
const base = (files, mb = 1) => [
	"--base-mb",
	`${mb}`,
	"--base-files",
	`${files}`,
];

test("growth far past the reference is a ::warning:: line with the change, and it passes", () => {
	const r = checker({ files: 1104, size: 3_000_000 })(...base(100));
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.ok(
		out(r).includes(`::warning::${FILES(1105, 100, "+1005 files")}`),
		r.stdout,
	);
	assert.ok(
		out(r).includes(
			"::warning::3.0 MB unpacked, reference 1 MB (+2.0 MB vs baseline)",
		),
		r.stdout,
	);
	assert.equal(out(r).at(-1), "ok");
	assert.equal(r.stderr, "");
});

test("below the reference the change prints plainly", () => {
	const r = checker({ files: 99 })(...base(105));
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.ok(out(r).includes(FILES(100, 105, "-5 files")), r.stdout);
	assert.doesNotMatch(r.stdout, /::warning::/);
});

test("a missing or non-numeric reference fails, each on its own", () => {
	const run = checker({ files: 0 });
	for (const [args, unit] of [
		[["--base-files", "1"], "mb"],
		[["--base-mb", "1", "--base-files", "x"], "files"],
	]) {
		const r = run(...args);
		assert.equal(r.status, 1, r.stdout + r.stderr);
		assert.deepEqual(r.stderr.trim().split(/\r?\n/), [
			`::error::no reference ${unit} for this platform`,
		]);
	}
});

test("another platform's prebuild fails whatever the sizes", () => {
	const run = checker({ files: 0, prebuild: "aix-ppc64" });
	const r = run(...base(100));
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stderr, /::error::a prebuild for another platform ships: /);
});

test("--paths fails an entry past MAX_PATH once extracted", () => {
	const r = checker({ files: 0 })(...base(100), "--paths", "--prefix", "250");
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(
		r.stderr,
		/::error::\d+ chars once extracted under a 250-char folder: /,
	);
});
