// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { OpenAsk } from "./dock-tabs";
import type { PanelSearch } from "./panel-model";
import {
	type OpenTab,
	PANEL_PLACES,
	searchOfTab,
	type TabRef,
} from "./panel-places";
import type { PaneTool } from "./use-thread-panes";

/** A sub-agent's place in the URL, which the thread page opens. */
const SUBAGENT = "sub-agent:";
const subagentOf = (search: PanelSearch): string | null =>
	search.panel === "sub-agents" && search.section?.startsWith(SUBAGENT)
		? search.section.slice(SUBAGENT.length)
		: null;

const PULL = "pull-requests:";

/** The tabs a panel state shows, the top one first. */
export function tabsOf(search: PanelSearch): TabRef[] {
	const { panel, split, section, path, command } = search;
	const top = ((): TabRef | null => {
		if (!panel || panel === "new") return null;
		if (panel === "files" && path) return { type: "file", key: path };
		if (panel === "command")
			return command ? { type: "command", key: command } : null;
		const agent = subagentOf(search);
		if (agent) return { type: "sub-agent", key: agent };
		if (panel === "pull-requests" && section?.startsWith(PULL))
			return { type: "pull-request", key: section.slice(PULL.length) };
		return { type: panel };
	})();
	const under: TabRef | null =
		!top || !split || split === "new" ? null : { type: split };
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
	/** The thread is about a project or a schedule. */
	kind: boolean;
	show: (search: PanelSearch, how: { from?: OpenAsk["from"] }) => void;
	openPane: (id: PaneTool["id"]) => void;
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
				const { pane } = PANEL_PLACES[tab.type];
				const can =
					pane === "kind"
						? h.kind
						: pane === "command" ||
							h.tools.some((t) => t.id === pane && !t.unavailable);
				if (!can) return false;
				if (pane === "terminal") {
					h.openPane(pane);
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
