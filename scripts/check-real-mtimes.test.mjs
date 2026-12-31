// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { unpinnedReads } from "./check-real-mtimes.mjs";

const src = (/** @type {string[]} */ lines) => lines.join("\n");

test("flags each line that compares a real stat's mtime when the test pins none", () => {
	const text = src([
		"const before = statSync(file).mtimeMs;",
		"edit(file);",
		"expect(statSync(file).mtimeMs).toBeGreaterThan(before);",
	]);
	assert.deepEqual(unpinnedReads(text), [1, 3]);
});

test("passes a test that pins the time with utimesSync before it reads it", () => {
	const text = src([
		"utimesSync(file, t, t);",
		"expect(statSync(file).mtimeMs).toBe(t.getTime());",
	]);
	assert.deepEqual(unpinnedReads(text), []);
});

test("passes a fake file system's mtime, where no real stat is read", () => {
	assert.deepEqual(
		unpinnedReads("return { mtimeMs: f.mtimeMs, isFile: true };"),
		[],
	);
});

test("flags a destructured or bracketed read of a real stat's time", () => {
	const text = src([
		'it("a", () => {',
		"  const { mtimeMs } = statSync(file);",
		'  expect(statSync(file)["ctimeMs"]).toBe(1);',
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [2, 3]);
});

test("a pin in one test does not excuse an unpinned read in another", () => {
	const text = src([
		'it("pinned", () => {',
		"  utimesSync(a, t, t);",
		"  expect(statSync(a).mtimeMs).toBe(t.getTime());",
		"});",
		'it("not pinned", () => {',
		"  expect(statSync(b).mtimeMs).toBeGreaterThan(0);",
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [6]);
});

test("a pin in a beforeEach or in a helper the test calls counts for that test", () => {
	const hook = src([
		"beforeEach(() => utimesSync(a, t, t));",
		'it("a", () => expect(statSync(a).mtimeMs).toBe(1));',
	]);
	const helper = src([
		"const pin = (f) => utimesSync(f, t, t);",
		'it("a", () => { pin(a); expect(statSync(a).mtimeMs).toBe(1); });',
	]);
	assert.deepEqual([unpinnedReads(hook), unpinnedReads(helper)], [[], []]);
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

test("flags a read that comes before the test's own pin", () => {
	const text = src([
		'it("reads", () => {',
		"  const before = statSync(file).mtimeMs;",
		"  utimesSync(file, t, t);",
		"});",
		'it("pins first", () => {',
		"  utimesSync(file, t, t);",
		"  expect(statSync(file).mtimeMs).toBe(t.getTime());",
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [2]);
});

test("flags a test that reads the time of a stat a file-local helper took", () => {
	const text = src([
		"function info() {",
		"  return statSync(file);",
		"}",
		'it("reads", () => {',
		"  expect(info().mtimeMs).toBeGreaterThan(0);",
		"});",
		'it("ignores", () => {',
		"  expect(fake.mtimeMs).toBe(1);",
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [5]);
});

test("passes a test that reads a real time only to restore it with utimes", () => {
	const text = src([
		'it("restores", () => {',
		"  const { mtime, atime } = statSync(file);",
		'  writeFileSync(file, "x");',
		"  utimesSync(file, atime, mtime);",
		"});",
		'it("keeps one", () => {',
		"  const before = statSync(file).mtimeMs;",
		"  utimesSync(file, t, t);",
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [7]);
});

test("flags a captured time that a test also compares before it restores it", () => {
	const text = src([
		'it("compares", () => {',
		"  const before = statSync(file).mtime;",
		"  expect(before.getTime()).toBe(123);",
		"  utimesSync(file, before, before);",
		"});",
	]);
	assert.deepEqual(unpinnedReads(text), [2]);
});
