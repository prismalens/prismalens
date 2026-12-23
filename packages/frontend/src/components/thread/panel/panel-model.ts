// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextKind } from "@prismalens/contracts";
import { panelLink } from "./open-tab";

/** The panes as the URL names them (#1024); `new` is the empty panel. */
export const PANEL_IDS = [
	"kind",
	"thread",
	"changes",
	"files",
	"browser",
	"new",
] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** The diff widens the panel when it shows (#1101 category 16); the rest keep the person's width. */
export const paneWide = (id: PanelId): boolean => id === "changes";

/** Which diff the Changes tab shows (#1101 category 16); `all` when the URL names none. */
export const DIFF_SCOPES = ["all", "turn", "uncommitted", "outside"] as const;
export type DiffScope = (typeof DIFF_SCOPES)[number];

/** The Thread tab's sections, top first; each is absent when empty. */
export const THREAD_SECTIONS = [
	"pull-requests",
	"threads",
	"plan",
	"steps",
	"scheduled",
	"machine",
] as const;
export type ThreadSection = (typeof THREAD_SECTIONS)[number];

/**
 * `?panel=<tab>&section=<id>&path=&line=&scope=&turn=&view=&split=`: the panel's state on
 * every thread route. `path=<repo>:<path>&line=N` is the stable "file at line" address; `split`
 * names the pane tiled under the shown one. `?panel=<tab type>&key=` names a thing instead (`panelLink`).
 */
export interface PanelSearch {
	panel?: PanelId;
	section?: string;
	path?: string;
	line?: number;
	scope?: DiffScope;
	/** The turn's first seq, for `scope=turn`. */
	turn?: number;
	view?: "diff" | "file";
	split?: PanelId;
	/** Open find with this query: a palette hit lands with find at it (#1101 cat 13). */
	find?: string;
}

export function panelSearchOf(raw: Record<string, unknown>): PanelSearch {
	const search = panelLink(raw);
	const panel = PANEL_IDS.find((p) => p === search.panel);
	const line = Number(search.line);
	const turn = search.turn === undefined ? Number.NaN : Number(search.turn);
	const scope = DIFF_SCOPES.find((s) => s === search.scope);
	const split = PANEL_IDS.find((p) => p === search.split);
	return {
		...(panel ? { panel } : {}),
		...(typeof search.section === "string" && search.section
			? { section: search.section }
			: {}),
		...(typeof search.path === "string" && search.path
			? { path: search.path }
			: {}),
		...(Number.isInteger(line) && line > 0 ? { line } : {}),
		...(scope ? { scope } : {}),
		...(Number.isInteger(turn) && turn >= 0 && search.turn !== ""
			? { turn }
			: {}),
		...(search.view === "diff" || search.view === "file"
			? { view: search.view }
			: {}),
		...(split && split !== panel ? { split } : {}),
		...(typeof search.find === "string" && search.find
			? { find: search.find.slice(0, 200) }
			: {}),
	};
}

/** The kind tab's name; a thread with no subject has none. */
export const KIND_TAB: Record<ThreadContextKind, string | null> = {
	schedule: "Runs",
	project: "Project",
	none: null,
};
