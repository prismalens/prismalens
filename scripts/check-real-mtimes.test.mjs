// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { unpinnedReads } from "./check-real-mtimes.mjs";

test("flags each line that compares a real stat's mtime when the test pins none", () => {
	const src = [
		"const before = statSync(file).mtimeMs;",
		"edit(file);",
		"expect(statSync(file).mtimeMs).toBeGreaterThan(before);",
	].join("\n");
	assert.deepEqual(unpinnedReads(src), [1, 3]);
});

test("passes a test that pins the time with utimesSync before it reads it", () => {
	const src = [
		"utimesSync(file, t, t);",
		"expect(statSync(file).mtimeMs).toBe(t.getTime());",
	].join("\n");
	assert.deepEqual(unpinnedReads(src), []);
});

test("passes a fake file system's mtime, where no real stat is read", () => {
	assert.deepEqual(
		unpinnedReads("return { mtimeMs: f.mtimeMs, isFile: true };"),
		[],
	);
});

test("the repository's tests pin every real file time they read", () => {
	const script = join(
		dirname(fileURLToPath(import.meta.url)),
		"check-real-mtimes.mjs",
	);
	const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.match(
		r.stdout,
		/real-mtimes: every test pins the file times it reads/,
	);
});
