// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { prepare, seed, sentinelEnv, strays } from "./home-sentinel.mjs";

const SCRIPT = fileURLToPath(new URL("./home-sentinel.mjs", import.meta.url));
const fresh = () => {
	const dir = mkdtempSync(join(tmpdir(), "sentinel-"));
	prepare(dir);
	return dir;
};
const check = (dir) =>
	spawnSync(process.execPath, [SCRIPT, "check", dir], { encoding: "utf8" });

test("a prepared sentinel points every home, data and temp variable into it, and checks clean with exit 0", () => {
	const dir = fresh();
	assert.deepEqual(Object.keys(sentinelEnv(dir)).sort(), [
		"APPDATA",
		"HOME",
		"LOCALAPPDATA",
		"TEMP",
		"TMP",
		"TMPDIR",
		"USERPROFILE",
		"XDG_CACHE_HOME",
		"XDG_CONFIG_HOME",
		"XDG_DATA_HOME",
		"XDG_STATE_HOME",
	]);
	assert.equal(sentinelEnv(dir).HOME, join(dir, "ambient", "home"));
	assert.equal(sentinelEnv(dir).TMPDIR, join(dir, "temp"));
	const run = check(dir);
	assert.equal(run.status, 0, run.stderr);
});

test("an escape seeded in the ambient home fails the check with exit 1 and names it", () => {
	const dir = fresh();
	seed(dir, "ambient");
	assert.deepEqual(strays(dir), ["ambient/home/.prismalens-escape"]);
	const run = check(dir);
	assert.equal(run.status, 1);
	assert.match(run.stderr, /^ {2}ambient\/home\/\.prismalens-escape$/m);
});

test("an escape seeded in the redirected temp fails the check with exit 1 and names it", () => {
	const dir = fresh();
	seed(dir, "temp");
	assert.deepEqual(strays(dir), ["temp/.prismalens-escape"]);
	const run = check(dir);
	assert.equal(run.status, 1);
	assert.match(run.stderr, /^ {2}temp\/\.prismalens-escape$/m);
});

test("a named exception and its contents pass; a folder beside it, empty or not, is a stray", () => {
	const dir = fresh();
	mkdirSync(join(dir, "ambient", "xdg-cache", "tool", "deep"), {
		recursive: true,
	});
	writeFileSync(join(dir, "ambient", "xdg-cache", "tool", "deep", "f"), "");
	mkdirSync(join(dir, "ambient", "xdg-cache", "other"));
	mkdirSync(join(dir, "ambient", "home", ".prismalens"));
	assert.deepEqual(
		strays(dir, [{ path: "ambient/xdg-cache/tool", owner: "a tool" }]),
		["ambient/home/.prismalens/", "ambient/xdg-cache/other/"],
	);
});

test("prove on a clean sentinel catches both seeded escapes, exits 0 and leaves it clean", () => {
	const dir = fresh();
	const run = spawnSync(process.execPath, [SCRIPT, "prove", dir], {
		encoding: "utf8",
	});
	assert.equal(run.status, 0, run.stderr);
	assert.match(
		run.stdout,
		/the seeded ambient escape ambient\/home\/\.prismalens-escape fails it/,
	);
	assert.match(
		run.stdout,
		/the seeded temp escape temp\/\.prismalens-escape fails it/,
	);
	assert.deepEqual(strays(dir), []);
});

test("prove on a sentinel with a stray exits 1 before seeding", () => {
	const dir = fresh();
	writeFileSync(join(dir, "temp", "left"), "");
	const run = spawnSync(process.execPath, [SCRIPT, "prove", dir], {
		encoding: "utf8",
	});
	assert.equal(run.status, 1);
	assert.match(run.stderr, /^ {2}temp\/left$/m);
	assert.doesNotMatch(run.stdout, /seeded/);
});
