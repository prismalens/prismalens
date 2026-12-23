// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The state a collapsed row says about what is under it: the worst one, icons only. */
export type Worst = "needs" | "failed" | "unread" | "working";
export type Band = Worst | "rest";

const RANK: Record<Band, number> = { needs: 0, failed: 1, unread: 2, working: 3, rest: 4 };

export interface TreeRow<T> {
	item: T;
	id: string;
	depth: number;
	hasChildren: boolean;
	open: boolean;
	/** The worst band anywhere below, open or not; null when all of it is done. */
	worstBelow: Worst | null;
}

/**
 * Items as tree rows: roots in the given order, children by band (needs, failed,
 * unread, working, rest) then the given order. An item whose parent is not listed is a root.
 */
export function treeRows<T>(
	items: readonly T[],
	idOf: (t: T) => string,
	parentOf: (t: T) => string | null,
	bandOf: (t: T) => Band,
	isOpen: (id: string) => boolean,
	/** The band a row is placed by, when it differs from the one it shows. */
	placeOf: (t: T) => Band = bandOf,
): TreeRow<T>[] {
	const ids = new Set(items.map(idOf));
	const kids = new Map<string, T[]>();
	const roots: T[] = [];
	for (const t of items) {
		const p = parentOf(t);
		if (p && ids.has(p) && p !== idOf(t))
			kids.set(p, [...(kids.get(p) ?? []), t]);
		else roots.push(t);
	}
	const order = new Map(items.map((t, i) => [idOf(t), i]));
	for (const list of kids.values())
		list.sort(
			(a, b) =>
				RANK[placeOf(a)] - RANK[placeOf(b)] ||
				(order.get(idOf(a)) ?? 0) - (order.get(idOf(b)) ?? 0),
		);
	const worst = new Map<string, Worst | null>();
	const seen = new Set<string>();
	const worstOf = (id: string): Worst | null => {
		if (worst.has(id)) return worst.get(id) ?? null;
		if (seen.has(id)) return null;
		seen.add(id);
		let w: Worst | null = null;
		for (const c of kids.get(id) ?? []) {
			for (const b of [bandOf(c), worstOf(idOf(c))])
				if (b && b !== "rest" && (!w || RANK[b] < RANK[w])) w = b;
		}
		worst.set(id, w);
		return w;
	};
	const out: TreeRow<T>[] = [];
	const walk = (t: T, depth: number, path: Set<string>) => {
		const id = idOf(t);
		const children = kids.get(id) ?? [];
		const open = children.length > 0 && isOpen(id);
		out.push({
			item: t,
			id,
			depth,
			hasChildren: children.length > 0,
			open,
			worstBelow: worstOf(id),
		});
		if (!open) return;
		for (const c of children)
			if (!path.has(idOf(c))) walk(c, depth + 1, new Set([...path, idOf(c)]));
	};
	for (const r of roots) walk(r, 0, new Set([idOf(r)]));
	return out;
}

/** Indent in px: 10 a level to 3, then a 3px tick a level (a compressed rail). */
export const railIndent = (depth: number) =>
	Math.min(depth, 3) * 10 + Math.max(0, depth - 3) * 3;
