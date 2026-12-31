// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Windows keeps a dead parent's id in `ParentProcessId` and reuses pids, so a pid alone
 * names no process (#1401). A process here is its pid plus `Created`, its creation time in
 * epoch milliseconds, and a child is only one created after its parent.
 */

/**
 * The process the proof launched. `launch.running` is whether Node still saw it running once
 * `all` was listed: Node frees the pid only as it records the exit, so the pid's holder is then
 * the root. Otherwise the root is gone, `pid` as of `launch.from`, read before `spawn`; being
 * gone, it never matches a listed process, and any holder of its pid bounds its children.
 * `launch.until`, when Node recorded the exit, bounds them when a later holder went unseen.
 */
export function rootOf(all, pid, launch) {
	const { from: Created, until: Until } = launch;
	const gone = { ProcessId: pid, Created, gone: true, ...(Until && { Until }) };
	return launch.running ? (all.find((p) => p.ProcessId === pid) ?? gone) : gone;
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
	for (const p of [...all, ...known.filter((q) => !q.gone)]) {
		const seen = holders.get(p.ProcessId) ?? new Set();
		holders.set(p.ProcessId, seen.add(p.Created));
	}
	const tree = all.filter((p) => known.some((q) => !q.gone && same(p, q)));
	const parents = [...known];
	for (let i = 0; i < parents.length; i++) {
		const parent = parents[i];
		const bound = Math.min(
			...[...(holders.get(parent.ProcessId) ?? [])].filter((created) =>
				parent.gone ? created >= parent.Created : created > parent.Created,
			),
		);
		const children = all.filter(
			(p) =>
				p.ParentProcessId === parent.ProcessId &&
				p.Created >= parent.Created &&
				p.Created < bound &&
				!(p.Created > parent.Until) &&
				!parents.some((q) => same(p, q)),
		);
		tree.push(...children);
		parents.push(...children);
	}
	return tree;
}
