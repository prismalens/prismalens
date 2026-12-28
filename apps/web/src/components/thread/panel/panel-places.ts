// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PanelTabId } from "@/registry/registry.gen";
import type { DiffScope, PanelId, PanelSearch } from "./panel-model";

export interface PanelPlace {
	/** The pane that draws it; `terminal` is the bottom panel. */
	pane: PanelId | "terminal";
	/** Set when there can be many: opening one names which, and this is where that one is. */
	placeOf?: (key: string) => PanelSearch;
}

/**
 * Where each tab type sits. The route reads an address with this before the thread page's
 * code loads, so it stays apart from the entries in `panel.panelTabs.ts`, which spread it.
 */
export const PANEL_PLACES: { readonly [Id in PanelTabId]: PanelPlace } = {
	changes: { pane: "changes" },
	files: { pane: "files" },
	// `<repo>:<path>`
	file: { pane: "files", placeOf: (path) => ({ path }) },
	browser: { pane: "browser" },
	terminal: { pane: "terminal" },
	"pull-requests": { pane: "pull-requests" },
	"pull-request": {
		pane: "pull-requests",
		placeOf: (id) => ({ section: `pull-requests:${id}` }),
	},
	"sub-agents": { pane: "sub-agents" },
	"sub-agent": {
		pane: "sub-agents",
		placeOf: (sessionId) => ({ section: `sub-agent:${sessionId}` }),
	},
	// The publishing event's `branch:seq`
	page: { pane: "page", placeOf: (page) => ({ page }) },
	// The ask that wants to run it
	command: { pane: "command", placeOf: (command) => ({ command }) },
	kind: { pane: "kind" },
};
const PANEL_TAB_IDS = Object.keys(PANEL_PLACES) as PanelTabId[];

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
};

/** The panel state that shows a tab; null for a terminal, or a type that needs a key and got none. */
export function searchOfTab({
	type,
	key,
	params,
}: OpenTab): PanelSearch | null {
	const { pane, placeOf }: PanelPlace = PANEL_PLACES[type];
	if (pane === "terminal" || (placeOf && !key)) return null;
	return {
		panel: pane,
		...(params?.line ? { line: params.line } : {}),
		...(params?.scope ? { scope: params.scope } : {}),
		...(params?.turn === undefined ? {} : { turn: params.turn }),
		...(placeOf && key ? placeOf(key) : {}),
	};
}

/** `?panel=<type>&key=<key>` as the panes know it: a link names a thing, whatever draws it. */
export function panelLink(
	search: Record<string, unknown>,
): Record<string, unknown> {
	const type = PANEL_TAB_IDS.find((id) => id === search.panel);
	// A pane's own name is read as it always was.
	if (
		!type ||
		(type === PANEL_PLACES[type].pane && typeof search.key !== "string")
	)
		return search;
	const key = typeof search.key === "string" ? search.key : undefined;
	const { key: _, ...rest } = search;
	return { ...rest, panel: undefined, ...searchOfTab({ type, key }) };
}
