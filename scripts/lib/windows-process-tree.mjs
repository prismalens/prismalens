// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Windows keeps a dead parent's id in `ParentProcessId` and reuses pids, so a pid alone
 * names no process (#1401). A process here is its pid plus `Created`, its creation time in
 * epoch milliseconds, and a child is only one created after its parent.
 */

/**
 * The process the proof launched. `launch.from` is read before `spawn`; `launch.to` while the
 * child was still known to run, so its pid had not been freed for reuse. A holder of the pid
 * created outside that window is another process; the root is then gone, `pid` as of `from`.
 */
export function rootOf(all, pid, launch) {
	return (
		all.find(
			(p) =>
				p.ProcessId === pid &&
				p.Created >= launch.from &&
				p.Created <= launch.to,
		) ?? { ProcessId: pid, Created: launch.from }
	);
}

/**
 * The live processes among `known` and every live process below them, including children
 * left behind when a parent exited. `known` may hold processes that are already gone.
 * `holders` keeps, across listings, the creation time of every process seen holding each pid:
 * a child created after the parent's pid passed to its next holder is that holder's, even once
 * the holder has exited.
 */
export function treeOf(all, known, holders = new Map()) {
	const same = (p, q) => p.ProcessId === q.ProcessId && p.Created === q.Created;
	for (const p of [...all, ...known]) {
		const seen = holders.get(p.ProcessId) ?? new Set();
		holders.set(p.ProcessId, seen.add(p.Created));
	}
	const tree = all.filter((p) => known.some((q) => same(p, q)));
	const parents = [...known];
	for (let i = 0; i < parents.length; i++) {
		const parent = parents[i];
		const bound = Math.min(
			...[...(holders.get(parent.ProcessId) ?? [])].filter(
				(created) => created > parent.Created,
			),
		);
		const children = all.filter(
			(p) =>
				p.ParentProcessId === parent.ProcessId &&
				p.Created >= parent.Created &&
				p.Created < bound &&
				!parents.some((q) => same(p, q)),
		);
		tree.push(...children);
		parents.push(...children);
	}
	return tree;
}
