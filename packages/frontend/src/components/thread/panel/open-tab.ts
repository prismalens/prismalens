// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { OpenAsk } from "./dock-tabs";
import type { DiffScope, PanelSearch } from "./panel-model";
import { findPanelTab, type PanelTabId, panelTabOf } from "./panel-tabs";
import type { PaneTool } from "./use-thread-panes";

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

export type OpenTab = TabRef & {
	params?: TabParams;
	/** What was pressed: a list or a link may open a glance. */
	from?: OpenAsk["from"];
};

/** A sub-agent's place in the URL. */
const SUBAGENT = "sub-agent:";
export const subagentOf = (search: PanelSearch): string | null =>
	search.panel === "thread" && search.section?.startsWith(SUBAGENT)
		? search.section.slice(SUBAGENT.length)
		: null;

const PULLS = "pull-requests";
const SUBAGENTS = "sub-agents";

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
	const { panel, split, section, path, page, command } = search;
	const top = ((): TabRef | null => {
		if (!panel || panel === "new") return null;
		if (panel === "files" && path) return { type: "file", key: path };
		if (panel === "page") return page ? { type: "page", key: page } : null;
		if (panel === "command")
			return command ? { type: "command", key: command } : null;
		if (panel !== "thread") return { type: panel };
		const agent = subagentOf(search);
		if (agent) return { type: "sub-agent", key: agent };
		if (section === PULLS) return { type: "pull-requests" };
		if (section?.startsWith(`${PULLS}:`))
			return { type: "pull-request", key: section.slice(PULLS.length + 1) };
		return section === SUBAGENTS ? { type: SUBAGENTS } : null;
	})();
	const under: TabRef | null =
		!top ||
		!split ||
		split === "new" ||
		split === "thread" ||
		split === "page" ||
		split === "command"
			? null
			: { type: split };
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

/** The thread page's side: what its panel shows, and how a tab opens in it. */
export function useTabHost(host: {
	threadId: string;
	/** The tabs on screen; empty while the panel is closed. */
	shown: readonly TabRef[];
	tools: readonly Pick<PaneTool, "id" | "unavailable">[];
	show: (search: PanelSearch, how: { from?: OpenAsk["from"] }) => void;
	openPane: (id: PanelTabId) => void;
}): void {
	const latest = useRef(host);
	latest.current = host;
	const { threadId } = host;
	const shown = JSON.stringify(host.shown);
	useEffect(() => {
		const mine: Page = {
			threadId,
			shown: JSON.parse(shown) as TabRef[],
			open: (tab) => {
				const h = latest.current;
				// A type with no tool of its own (a file, a pull request) opens where its pane's tool can.
				const { pane } = panelTabOf(tab.type);
				const tool =
					h.tools.find((t) => t.id === tab.type) ??
					h.tools.find((t) => panelTabOf(t.id).pane === pane);
				if (!tool || tool.unavailable) return false;
				if (pane === "terminal") {
					h.openPane("terminal");
					return true;
				}
				const next = searchOfTab(tab);
				if (!next) return false;
				h.show(next, tab.from ? { from: tab.from } : {});
				return true;
			},
		};
		set(mine);
		return () => {
			if (page === mine) set(null);
		};
	}, [threadId, shown]);
}
