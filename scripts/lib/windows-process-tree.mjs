// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Windows keeps a dead parent's id in `ParentProcessId` and reuses pids, so a pid alone
 * names no process (#1401). A process here is its pid plus `Created`, its creation time in
 * epoch milliseconds, and a child is only one created after its parent.
 */

/** The process the proof launched: the live entry for `pid`, else `pid` as of `spawnedAt`. */
export function rootOf(all, pid, spawnedAt) {
	return (
		all.find((p) => p.ProcessId === pid) ?? {
			ProcessId: pid,
			Created: spawnedAt,
		}
	);
}

/**
 * The live processes among `known` and every live process below them, including children
 * left behind when a parent exited. `known` may hold processes that are already gone.
 */
export function treeOf(all, known) {
	const same = (p, q) => p.ProcessId === q.ProcessId && p.Created === q.Created;
	const tree = all.filter((p) => known.some((q) => same(p, q)));
	const parents = [...known];
	for (let i = 0; i < parents.length; i++) {
		const parent = parents[i];
		// A live process holding the parent's pid but not the parent reused it.
		const reuser = all.find(
			(p) => p.ProcessId === parent.ProcessId && !same(p, parent),
		);
		const children = all.filter(
			(p) =>
				p.ParentProcessId === parent.ProcessId &&
				p.Created >= parent.Created &&
				(!reuser || p.Created < reuser.Created) &&
				!parents.some((q) => same(p, q)),
		);
		tree.push(...children);
		parents.push(...children);
	}
	return tree;
}
