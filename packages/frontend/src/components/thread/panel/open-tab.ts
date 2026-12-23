// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { PaneTool } from "./PaneMenu";
import type { DiffScope, PanelSearch } from "./panel-model";
import { findPanelTab, type PanelTabId, panelTabOf } from "./panel-tabs";

/** One thing the right panel can show: its type and, where there can be many, which one. */
export interface TabRef {
	type: PanelTabId;
	key?: string;
}

/** Where to land inside it. */
export interface TabParams {
	line?: number;
	scope?: DiffScope;
	turn?: number;
}

export type OpenTab = TabRef & { params?: TabParams };

/** A sub-agent's place in the URL, which the thread page opens. */
const SUBAGENT = "sub-agent:";
export const subagentOf = (search: PanelSearch): string | null =>
	search.panel === "thread" && search.section?.startsWith(SUBAGENT)
		? search.section.slice(SUBAGENT.length)
		: null;

const PULLS = "pull-requests";

/** The panel state that shows a tab; null for a terminal, or a type that needs a key and got none. */
export function searchOfTab({
	type,
	key,
	params,
}: OpenTab): PanelSearch | null {
	const { pane, place, placeOf } = panelTabOf(type);
	if (pane === "terminal" || (placeOf && !key)) return null;
	return {
		panel: pane,
		...(params?.line ? { line: params.line } : {}),
		...(params?.scope ? { scope: params.scope } : {}),
		...(params?.turn === undefined ? {} : { turn: params.turn }),
		...(placeOf && key ? placeOf(key) : place),
	};
}

/** `?panel=<type>&key=<key>` as the panes know it: a link names a thing, whatever draws it. */
export function panelLink(
	search: Record<string, unknown>,
): Record<string, unknown> {
	const tab = findPanelTab(search.panel);
	// A pane's own name is read as it always was.
	if (!tab || tab.id === tab.pane) return search;
	const key = typeof search.key === "string" ? search.key : undefined;
	const { key: _, ...rest } = search;
	return { ...rest, panel: undefined, ...searchOfTab({ type: tab.id, key }) };
}

/** The tabs a panel state shows, the top one first. */
export function tabsOf(search: PanelSearch): TabRef[] {
	const { panel, split, section, path } = search;
	const top = ((): TabRef | null => {
		if (!panel || panel === "new") return null;
		if (panel === "files" && path) return { type: "file", key: path };
		if (panel !== "thread") return { type: panel };
		const agent = subagentOf(search);
		if (agent) return { type: "sub-agent", key: agent };
		if (section === PULLS) return { type: "pull-requests" };
		if (section?.startsWith(`${PULLS}:`))
			return { type: "pull-request", key: section.slice(PULLS.length + 1) };
		return { type: section === "threads" ? "sub-agents" : "details" };
	})();
	const under: TabRef | null =
		!top || !split || split === "new"
			? null
			: { type: split === "thread" ? "details" : split };
	return [top, under].filter((t): t is TabRef => !!t);
}

interface Page {
	threadId: string;
	shown: readonly TabRef[];
	open: (tab: OpenTab) => boolean;
}

/** The thread page on screen, outside React, so a row anywhere on it can open a tab. */
let page: Page | null = null;
const listeners = new Set<() => void>();
const set = (next: Page | null) => {
	page = next;
	for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
	listeners.add(l);
	return () => listeners.delete(l);
};

/** Opens a tab in the thread on screen; false when none is, or the tab can't open there. */
export const openTab = (tab: OpenTab): boolean => page?.open(tab) ?? false;

const NONE: readonly TabRef[] = [];

/** What the right panel shows now for this thread; empty while it is closed. */
export function useShownTabs(threadId: string): readonly TabRef[] {
	const read = () => (page?.threadId === threadId ? page.shown : NONE);
	return useSyncExternalStore(subscribe, read, () => NONE);
}

/**
 * The thread page's side: it draws `search` and the sub-agent it views, and an opened tab
 * moves them. A type its thread has nothing for stays shut.
 */
export function useTabHost(host: {
	threadId: string;
	search: PanelSearch;
	subagentId: string | null;
	tools: readonly Pick<PaneTool, "id" | "unavailable">[];
	openPanel: (next: PanelSearch) => void;
	openPane: (id: PaneTool["id"]) => void;
	viewSubagent: (sessionId: string | null) => void;
}): void {
	const latest = useRef(host);
	latest.current = host;
	const { threadId, search, subagentId, openPanel, viewSubagent } = host;
	const linked = subagentOf(search);
	// A link's sub-agent becomes the page's own state, so Back and the tabs work as if it was clicked.
	useEffect(() => {
		if (!linked) return;
		viewSubagent(linked);
		openPanel({ panel: "thread" });
	}, [linked, openPanel, viewSubagent]);
	const viewed: TabRef[] =
		search.panel && subagentId
			? [{ type: "sub-agent", key: subagentId }]
			: tabsOf(search);
	const shown = JSON.stringify(viewed);
	useEffect(() => {
		const mine: Page = {
			threadId,
			shown: JSON.parse(shown) as TabRef[],
			open: (tab) => {
				const h = latest.current;
				const { pane } = panelTabOf(tab.type);
				const tool = h.tools.find((t) => t.id === pane);
				if (!tool || tool.unavailable) return false;
				if (pane === "terminal") {
					h.openPane(pane);
					return true;
				}
				const next = searchOfTab(tab);
				if (!next) return false;
				if (tab.type === "sub-agent" && tab.key) {
					h.viewSubagent(tab.key);
					h.openPanel({ panel: h.search.panel ?? "thread" });
					return true;
				}
				h.viewSubagent(null);
				// The pane's own opener keeps the tab in the row once another one shows.
				if (Object.keys(next).length === 1) h.openPane(pane);
				else h.openPanel(next);
				return true;
			},
		};
		set(mine);
		return () => {
			if (page === mine) set(null);
		};
	}, [threadId, shown]);
}
