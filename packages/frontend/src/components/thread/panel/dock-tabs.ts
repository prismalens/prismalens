// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { DockTab } from "./panel-layout";
import { type PanelTabId, panelTabOf } from "./panel-tabs";

/** Closes that can be undone, per thread. */
export const CLOSES_KEPT = 10;

/** A closed tab and where it was. */
export interface ClosedTab {
	tab: DockTab;
	/** The dock's group, and its place in that group's row. */
	group: string;
	index: number;
}

/** What a thread's panel holds, apart from where each tab sits. */
export interface TabsState {
	tabs: readonly DockTab[];
	/** Tab ids, the last used first. */
	used: readonly string[];
	/** One entry per close, however many tabs it closed; the last one first. */
	closes: readonly (readonly ClosedTab[])[];
}

export const NO_TABS: TabsState = { tabs: [], used: [], closes: [] };

export interface OpenAsk {
	type: PanelTabId;
	key?: string;
	/** From a list or a link it may be a glance; from a key or `+` it stays. */
	from: "list" | "link" | "key" | "plus";
	/** A second view of a thing already open. */
	another?: boolean;
}

export interface Opened {
	state: TabsState;
	/** The tab to show. */
	id: string;
	/** The temporary tab it takes the place of. */
	replaces?: string;
}

const touch = (used: readonly string[], id: string) => [
	id,
	...used.filter((u) => u !== id),
];
const drop = (state: TabsState, ids: ReadonlySet<string>): TabsState => ({
	...state,
	tabs: state.tabs.filter((t) => !ids.has(t.id)),
	used: state.used.filter((u) => !ids.has(u)),
});

export const markUsed = (state: TabsState, id: string): TabsState => ({
	...state,
	used: touch(state.used, id),
});

/** A temporary tab becomes one that stays. */
export const keepTab = (state: TabsState, id: string): TabsState => ({
	...state,
	tabs: state.tabs.map((t) => {
		if (t.id !== id || !t.temporary) return t;
		const { temporary: _, ...kept } = t;
		return kept;
	}),
});

/**
 * Opens a thing: its last used view when it is open, else a new tab. `beside` is the ids of the
 * group it opens in: a glance takes the place of that group's temporary tab.
 */
export function openIn(
	state: TabsState,
	ask: OpenAsk,
	o: { id: string; beside: readonly string[]; glances: boolean },
): Opened {
	const type = panelTabOf(ask.type);
	const key = type.placeOf ? ask.key : undefined;
	const open = state.tabs.filter((t) => t.type === ask.type && t.key === key);
	const lastId = state.used.find((id) => open.some((t) => t.id === id));
	const last = open.find((t) => t.id === lastId) ?? open[0];
	if (last && !ask.another)
		// Asked for again, a glance stays.
		return { state: markUsed(keepTab(state, last.id), last.id), id: last.id };
	const glance =
		o.glances &&
		!!type.temporary &&
		!ask.another &&
		(ask.from === "list" || ask.from === "link");
	const replaces = glance
		? state.tabs.find((t) => t.temporary && o.beside.includes(t.id))?.id
		: undefined;
	const tab: DockTab = {
		id: o.id,
		type: ask.type,
		...(key ? { key } : {}),
		...(glance ? { temporary: true as const } : {}),
	};
	const left = replaces ? drop(state, new Set([replaces])) : state;
	return {
		state: { ...left, tabs: [...left.tabs, tab], used: touch(left.used, o.id) },
		id: o.id,
		...(replaces ? { replaces } : {}),
	};
}

/** Puts tabs away as one close. `where` gives each one's place; an unknown id is ignored. */
export function closeTabs(
	state: TabsState,
	ids: readonly string[],
	where: (id: string) => { group: string; index: number },
): TabsState {
	const closed = state.tabs
		.filter((t) => ids.includes(t.id))
		.map((tab) => ({ tab, ...where(tab.id) }));
	if (!closed.length) return state;
	return {
		...drop(state, new Set(closed.map((c) => c.tab.id))),
		closes: [closed, ...state.closes].slice(0, CLOSES_KEPT),
	};
}

/**
 * Undoes the last close, or the one that closed `id`: exactly those tabs come back. `back` is in
 * the order that puts each one in its old place.
 */
export function reopen(
	state: TabsState,
	id?: string,
): { state: TabsState; back: readonly ClosedTab[] } {
	const close = id
		? state.closes.find((c) => c.some((x) => x.tab.id === id))
		: state.closes[0];
	if (!close) return { state, back: [] };
	const back = [...close].sort((a, b) => a.index - b.index);
	return {
		state: {
			tabs: [...state.tabs, ...back.map((c) => c.tab)],
			used: [...state.used, ...back.map((c) => c.tab.id)],
			closes: state.closes.filter((c) => c !== close),
		},
		back,
	};
}
