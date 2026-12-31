// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { findPanelTab, type PanelTabId } from "./panel-tabs";

/** One tab of a thread's panel. `tabs` is the only record of what a tab is; the dock holds places. */
export interface DockTab {
	id: string;
	type: PanelTabId;
	/** Which one, where a type has many. */
	key?: string;
	/** Gives way to the next one opened from a list or a link, until the person keeps it. */
	temporary?: true;
}

/** A group's tabs, or a split of groups that runs across its parent's. */
export type DockNode =
	| { size: number; tabs: string[]; shown: string }
	| { size: number; split: DockNode[] };

export interface DockPlaces {
	/** Which way the outermost split runs. */
	across: boolean;
	width: number;
	height: number;
	root: DockNode;
}

export interface PanelLayout {
	v: 1;
	tabs: DockTab[];
	/** Null before the dock first drew: every tab is in one group. */
	dock: DockPlaces | null;
	/** The tab in use; each group's shown tab is with its place. */
	active?: string;
}

export const EMPTY_LAYOUT: PanelLayout = { v: 1, tabs: [], dock: null };

/** Saved layouts are kept for this many threads, the last used first. */
export const LAYOUTS_KEPT = 200;

type Raw = Record<string, unknown>;
const record = (v: unknown): Raw | null =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null;
const size = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

function tabIn(v: unknown): DockTab | null {
	const r = record(v);
	const type = findPanelTab(r?.type);
	if (!r || !type || typeof r.id !== "string" || !r.id) return null;
	const key = typeof r.key === "string" && r.key ? r.key : undefined;
	if (type.placeOf && !key) return null;
	return {
		id: r.id,
		type: type.id,
		...(type.placeOf && key ? { key } : {}),
		...(r.temporary === true && type.temporary ? { temporary: true } : {}),
	};
}

/** A node with only the tabs in `left`, each taken once; null when none is. */
function nodeIn(v: unknown, left: Set<string>): DockNode | null {
	const r = record(v);
	if (!r) return null;
	const share = size(r.size) ?? 1;
	if (Array.isArray(r.split)) {
		const split = r.split.flatMap((n) => nodeIn(n, left) ?? []);
		// A split of one keeps its level: the levels below it run the other way.
		return split.length ? { size: share, split } : null;
	}
	const tabs = (Array.isArray(r.tabs) ? r.tabs : []).filter(
		(id): id is string => typeof id === "string" && left.delete(id),
	);
	const first = tabs[0];
	if (first === undefined) return null;
	const shown = tabs.find((id) => id === r.shown) ?? first;
	return { size: share, tabs, shown };
}

/** The node with `ids` added at the end of its first group. */
function withLost(node: DockNode, ids: readonly string[]): DockNode {
	if ("tabs" in node) return { ...node, tabs: [...node.tabs, ...ids] };
	const [first, ...rest] = node.split;
	return first ? { ...node, split: [withLost(first, ids), ...rest] } : node;
}

/**
 * A layout from storage, made whole: an unknown type, a second tab with the same id and a place
 * without a tab go; a tab without a place joins the first group.
 */
export function layoutOf(raw: unknown): PanelLayout {
	const r = record(raw);
	if (!r || r.v !== 1 || !Array.isArray(r.tabs)) return EMPTY_LAYOUT;
	const byId = new Map<string, DockTab>();
	for (const v of r.tabs) {
		const tab = tabIn(v);
		if (tab && !byId.has(tab.id)) byId.set(tab.id, tab);
	}
	const tabs = [...byId.values()];
	const active = tabs.find((t) => t.id === r.active)?.id;
	const used = active ? { active } : {};
	const dock = record(r.dock);
	const lost = new Set(byId.keys());
	const root = nodeIn(dock?.root, lost);
	const width = size(dock?.width);
	const height = size(dock?.height);
	if (!dock || !root || !width || !height)
		return { v: 1, tabs, dock: null, ...used };
	return {
		v: 1,
		tabs,
		dock: {
			across: dock.across === true,
			width,
			height,
			root: withLost(root, [...lost]),
		},
		...used,
	};
}

const idsOf = (node: DockNode): string[] =>
	"tabs" in node ? node.tabs : node.split.flatMap(idsOf);

/** The layout with every group's tabs in one, in the order they read. */
export function oneGroup(layout: PanelLayout): PanelLayout {
	if (!layout.dock) return layout;
	const tabs = idsOf(layout.dock.root);
	const shown = layout.active ?? tabs[0];
	if (shown === undefined) return layout;
	return {
		...layout,
		dock: { ...layout.dock, root: { size: 1, tabs, shown } },
	};
}

const LAYOUT_KEY = "pl.panel.dock.";
const RECENT_KEY = "pl.panel.docks";

function recent(): string[] {
	try {
		const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
		return Array.isArray(v)
			? v.filter((x): x is string => typeof x === "string")
			: [];
	} catch {
		return [];
	}
}

/** The thread's layout on this device; empty where storage is absent or unreadable. */
export function readLayout(threadId: string): PanelLayout {
	try {
		return layoutOf(
			JSON.parse(localStorage.getItem(LAYOUT_KEY + threadId) ?? "null"),
		);
	} catch {
		return EMPTY_LAYOUT;
	}
}

export function writeLayout(threadId: string, layout: PanelLayout): void {
	try {
		const ids = [threadId, ...recent().filter((id) => id !== threadId)];
		// Room first: a full store refuses the write.
		for (const id of ids.slice(LAYOUTS_KEPT))
			localStorage.removeItem(LAYOUT_KEY + id);
		localStorage.setItem(
			RECENT_KEY,
			JSON.stringify(ids.slice(0, LAYOUTS_KEPT)),
		);
		localStorage.setItem(LAYOUT_KEY + threadId, JSON.stringify(layout));
	} catch {}
}
