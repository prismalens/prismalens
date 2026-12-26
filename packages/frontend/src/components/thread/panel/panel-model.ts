// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextKind } from "@prismalens/contracts";
import { panelLink } from "./panel-places";

/** The panes as the URL names them (#1024); `new` is the empty panel. */
export const PANEL_IDS = [
	"kind",
	"pull-requests",
	"sub-agents",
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

/**
 * `panel=thread` once named a tab of the thread's details. Its pull requests and sub-agents are
 * tabs of their own now; an address for the rest opens the thread, or the pane tiled under it.
 */
function withoutDetails(
	search: Record<string, unknown>,
): Record<string, unknown> {
	if (search.panel !== "thread" && search.panel !== "details") return search;
	const { section, split } = search;
	const at = typeof section === "string" ? section : "";
	if (/^pull-requests(:|$)/.test(at))
		return {
			...search,
			panel: "pull-requests",
			section: at === "pull-requests" ? undefined : at,
		};
	if (at === "threads" || at.startsWith("sub-agent:"))
		return {
			...search,
			panel: "sub-agents",
			section: at === "threads" ? undefined : at,
		};
	return { ...search, panel: split, section: undefined, split: undefined };
}

export function panelSearchOf(raw: Record<string, unknown>): PanelSearch {
	const search = withoutDetails(panelLink(raw));
	const panel = PANEL_IDS.find((p) => p === search.panel);
	const line = Number(search.line);
	const turn = search.turn === undefined ? Number.NaN : Number(search.turn);
	const scope = DIFF_SCOPES.find((s) => s === search.scope);
	const split = PANEL_IDS.find((p) => p === search.split);
	return {
		// The router lays this over the raw address, so a name nothing draws is cleared in words.
		...(raw.panel === undefined
			? {}
			: { panel: undefined, section: undefined, split: undefined }),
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
