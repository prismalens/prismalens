// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { rootOf, treeOf } from "./windows-process-tree.mjs";

const spawnedAt = 1_000_000;
/** Read just before `spawn`; `running` is whether Node still saw the root running once the listing returned. */
const launch = { from: spawnedAt, running: false };
const ids = (tree) => tree.map((p) => p.ProcessId).sort((a, b) => a - b);
const tree = (all, running = false) =>
	ids(treeOf(all, [rootOf(all, 10, { ...launch, running })]));

test("a process whose stale parent id names a reused pid is not in the tree", () => {
	assert.deepEqual(
		tree(
			[
				{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 5 },
				{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
				{ ProcessId: 30, ParentProcessId: 20, Created: spawnedAt + 900 },
				// 40 predates 30: its parent was an earlier process that held pid 30.
				{ ProcessId: 40, ParentProcessId: 30, Created: spawnedAt - 5_000 },
				// 50 predates the root: its parent was an earlier holder of pid 10.
				{ ProcessId: 50, ParentProcessId: 10, Created: spawnedAt - 9_000 },
			],
			true,
		),
		[10, 20, 30],
	);
});

test("an exited root still owns the orphans it left, and not a later holder of its pid or that holder's children", () => {
	assert.deepEqual(
		tree([
			{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
			{ ProcessId: 21, ParentProcessId: 20, Created: spawnedAt + 60 },
			{ ProcessId: 60, ParentProcessId: 10, Created: spawnedAt - 1 },
		]),
		[20, 21],
	);
	const root = { ProcessId: 10, Created: spawnedAt + 5 };
	const later = [
		{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 500 },
		{ ProcessId: 11, ParentProcessId: 10, Created: spawnedAt + 600 },
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
	];
	assert.deepEqual(ids(treeOf(later, [root])), [20]);
});

test("a child whose parent was ended after the last listing is still found through that parent", () => {
	const parent = {
		ProcessId: 20,
		ParentProcessId: 10,
		Created: spawnedAt + 50,
	};
	const root = { ProcessId: 10, Created: spawnedAt + 5 };
	const now = [{ ProcessId: 25, ParentProcessId: 20, Created: spawnedAt + 70 }];
	assert.deepEqual(ids(treeOf(now, [root, parent])), [25]);
});

test("a process that took the root's pid after the root exited is not adopted as the root", () => {
	const all = [
		{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 500 },
		{ ProcessId: 11, ParentProcessId: 10, Created: spawnedAt + 600 },
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 3 },
	];
	assert.deepEqual(rootOf(all, 10, launch), {
		ProcessId: 10,
		Created: spawnedAt,
		gone: true,
	});
	assert.deepEqual(tree(all), [20]);
});

test("a process that took the root's pid in the same millisecond the root was last seen running is not adopted as the root", () => {
	const all = [{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 5 }];
	assert.deepEqual(rootOf(all, 10, launch), {
		ProcessId: 10,
		Created: spawnedAt,
		gone: true,
	});
	assert.deepEqual(tree(all), []);
});

test("a process that took the exited root's pid in the millisecond the launch began is not ended, nor its children", () => {
	const all = [
		{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt },
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 1 },
	];
	assert.deepEqual(tree(all), []);
});

test("the holder of the root's pid is the root while Node still sees the root running after the listing", () => {
	const all = [{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 3 }];
	assert.deepEqual(rootOf(all, 10, { ...launch, running: true }), all[0]);
});

test("a reuser's child stays out after the reuser exits, in a later listing", () => {
	const root = { ProcessId: 10, Created: spawnedAt + 3 };
	const holders = new Map();
	const first = [
		{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 500 },
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
	];
	assert.deepEqual(ids(treeOf(first, [root], holders)), [20]);
	const later = [
		{ ProcessId: 11, ParentProcessId: 10, Created: spawnedAt + 600 },
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
	];
	assert.deepEqual(ids(treeOf(later, [root], holders)), [20]);
});

test("a process of the tree that took an exited member's pid keeps its own children", () => {
	const root = { ProcessId: 10, Created: spawnedAt + 3 };
	const all = [
		{ ProcessId: 10, ParentProcessId: 1, Created: spawnedAt + 3 },
		// 30 was the root's first child and exited; the root's second child got its pid.
		{ ProcessId: 30, ParentProcessId: 10, Created: spawnedAt + 900 },
		{ ProcessId: 31, ParentProcessId: 30, Created: spawnedAt + 950 },
	];
	const gone = { ProcessId: 30, ParentProcessId: 10, Created: spawnedAt + 40 };
	assert.deepEqual(ids(treeOf(all, [root, gone])), [10, 30, 31]);
});

test("a child created after the root exited belongs to a later holder of its pid, even one never listed", () => {
	const all = [
		{ ProcessId: 20, ParentProcessId: 10, Created: spawnedAt + 50 },
		{ ProcessId: 70, ParentProcessId: 10, Created: spawnedAt + 900 },
	];
	const root = rootOf(all, 10, { ...launch, until: spawnedAt + 100 });
	assert.deepEqual(ids(treeOf(all, [root])), [20]);
});
