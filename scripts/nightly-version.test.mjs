#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tests nightlyVersion and writeVersion in scripts/nightly-version.mjs.

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nightlyVersion, writeVersion } from "./nightly-version.mjs";

const DESCRIPTION =
	"Run the coding agents you already use, such as Claude Code, Codex and OpenCode, in threads and git worktrees on your machine.";

test("computes next patch nightly version", () => {
	const version = nightlyVersion({
		stable: "0.5.3",
		date: "20261111",
		run: 812,
	});
	assert.equal(version, "0.5.4-nightly.20261111.812");
});

test("throws when computed nightly is below published nightly above", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.3",
				date: "20261111",
				run: 812,
				above: "0.5.4-nightly.20261112.900",
			}),
		(err) => {
			assert(err instanceof Error);
			assert.equal(
				err.message,
				"0.5.4-nightly.20261111.812 is below the published nightly 0.5.4-nightly.20261112.900",
			);
			return true;
		},
	);
});

test("returns computed nightly when above is equal to the result (re-run)", () => {
	const version = nightlyVersion({
		stable: "0.5.3",
		date: "20261111",
		run: 812,
		above: "0.5.4-nightly.20261111.812",
	});
	assert.equal(version, "0.5.4-nightly.20261111.812");
});

test("throws on invalid stable, date, or run arguments", () => {
	assert.throws(
		() => nightlyVersion({ stable: "0.5.4-rc.1", date: "20261111", run: 1 }),
		/the stable version "0.5.4-rc.1" isn't a plain x\.y\.z/,
	);
	assert.throws(
		() => nightlyVersion({ stable: "0.5.3", date: "2026-11-11", run: 1 }),
		/the date "2026-11-11" isn't YYYYMMDD/,
	);
	assert.throws(
		() => nightlyVersion({ stable: "0.5.3", date: "20261111", run: "0" }),
		/the run number "0" isn't a positive integer/,
	);
});

test("uses the explicit base for the nightly version", () => {
	assert.equal(
		nightlyVersion({
			stable: "0.5.11",
			base: "0.6.0",
			date: "20261213",
			run: 7,
		}),
		"0.6.0-nightly.20261213.7",
	);
});

test("rejects a prerelease base", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.6.0-rc.1",
				date: "20261213",
				run: 7,
			}),
		{ message: `the base version "0.6.0-rc.1" isn't a plain x.y.z` },
	);
});

test("rejects a malformed base", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.6",
				date: "20261213",
				run: 7,
			}),
		{ message: `the base version "0.6" isn't a plain x.y.z` },
	);
});

test("rejects a base below stable", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.5.0",
				date: "20261213",
				run: 7,
			}),
		{ message: "the base 0.5.0 isn't above the stable 0.5.11" },
	);
});

test("rejects a base equal to stable", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.5.11",
				date: "20261213",
				run: 7,
			}),
		{ message: "the base 0.5.11 isn't above the stable 0.5.11" },
	);
});

test("rejects an explicit-base nightly below the published nightly", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.6.0",
				date: "20261213",
				run: 7,
				above: "0.6.0-nightly.20261214.1",
			}),
		{
			message:
				"0.6.0-nightly.20261213.7 is below the published nightly 0.6.0-nightly.20261214.1",
		},
	);
});

test("allows an explicit-base nightly equal to the published nightly", () => {
	assert.equal(
		nightlyVersion({
			stable: "0.5.11",
			base: "0.6.0",
			date: "20261213",
			run: 7,
			above: "0.6.0-nightly.20261213.7",
		}),
		"0.6.0-nightly.20261213.7",
	);
});

test("allows an explicit-base nightly above an older release line", () => {
	assert.equal(
		nightlyVersion({
			stable: "0.5.11",
			base: "0.6.0",
			date: "20261213",
			run: 7,
			above: "0.5.12-nightly.20261212.3",
		}),
		"0.6.0-nightly.20261213.7",
	);
});

test("a null base preserves the next-patch behavior", () => {
	assert.equal(
		nightlyVersion({ stable: "0.5.11", base: null, date: "20261213", run: 7 }),
		"0.5.12-nightly.20261213.7",
	);
});

test("CLI prints the explicit-base nightly", () => {
	const result = spawnSync(
		process.execPath,
		[
			"scripts/nightly-version.mjs",
			"--stable",
			"0.5.11",
			"--base",
			"0.6.0",
			"--date",
			"20261213",
			"--run",
			"7",
		],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 0);
	assert.equal(result.stdout, "0.6.0-nightly.20261213.7\n");
	assert.equal(result.stderr, "");
});

test("CLI reports a base below stable", () => {
	const result = spawnSync(
		process.execPath,
		[
			"scripts/nightly-version.mjs",
			"--stable",
			"0.5.11",
			"--base",
			"0.5.0",
			"--date",
			"20261213",
			"--run",
			"7",
		],
		{ encoding: "utf8" },
	);
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.equal(
		result.stderr,
		"nightly-version: the base 0.5.0 isn't above the stable 0.5.11\n",
	);
});

test("writeVersion on temp package.json with tabs keeps other fields and writes version with tabs", () => {
	const dir = join(
		tmpdir(),
		`nightly-version-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(dir, { recursive: true });
	const pkgPath = join(dir, "package.json");
	try {
		const initialPkg = {
			name: "prismalens",
			version: "0.5.3",
			description: DESCRIPTION,
		};
		writeFileSync(
			pkgPath,
			`${JSON.stringify(initialPkg, null, "\t")}\n`,
			"utf8",
		);

		writeVersion(pkgPath, "0.5.4-nightly.20261111.812");

		const raw = readFileSync(pkgPath, "utf8");
		assert.match(raw, /"version": "0\.5\.4-nightly\.20261111\.812"/);
		assert(raw.includes('\t"name": "prismalens"'));
		assert(raw.includes('\t"version": "0.5.4-nightly.20261111.812"'));
		assert(raw.includes(`\t"description": "${DESCRIPTION}"`));

		const parsed = JSON.parse(raw);
		assert.equal(parsed.name, "prismalens");
		assert.equal(parsed.version, "0.5.4-nightly.20261111.812");
		assert.equal(parsed.description, DESCRIPTION);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("rejects build metadata in the base at the function seam", () => {
	assert.throws(
		() =>
			nightlyVersion({
				stable: "0.5.11",
				base: "0.6.0+ci.1",
				date: "20261213",
				run: 7,
			}),
		{ message: `the base version "0.6.0+ci.1" isn't a plain x.y.z` },
	);
});
test("CLI rejects build metadata in the base", () => {
	const cli = spawnSync(
		process.execPath,
		[
			"scripts/nightly-version.mjs",
			"--stable",
			"0.5.11",
			"--base",
			"0.6.0+ci.1",
			"--date",
			"20261213",
			"--run",
			"7",
		],
		{ encoding: "utf8" },
	);
	assert.deepEqual(
		[cli.status, cli.stdout, cli.stderr],
		[
			1,
			"",
			`nightly-version: the base version "0.6.0+ci.1" isn't a plain x.y.z\n`,
		],
	);
});
