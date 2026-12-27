// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { parseEventKey, type ThreadContextKind } from "@prismalens/contracts";
import { panelLink } from "./open-tab";

/** The panes as the URL names them (#1024); `new` is the empty panel. */
export const PANEL_IDS = [
	"kind",
	"thread",
	"changes",
	"files",
	"browser",
	"page",
	"command",
	"new",
] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** The diff widens the panel when it shows (#1101 category 16); the rest keep the person's width. */
export const paneWide = (id: PanelId): boolean =>
	id === "changes" || id === "page" || id === "command";

/** Which diff the Changes tab shows (#1101 category 16); `all` when the URL names none. */
export const DIFF_SCOPES = ["all", "turn", "uncommitted", "outside"] as const;
export type DiffScope = (typeof DIFF_SCOPES)[number];

/** Where in the details box an address lands. */
export const BOX_SECTIONS = ["workspace", "scheduled", "machine"] as const;
export type BoxSection = (typeof BOX_SECTIONS)[number];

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
	/** The Page tab's page: its publishing event's `branch:seq`, never the gateway's reusable id. */
	page?: string;
	/** The Command tab's command: the ask that wants to run it. */
	command?: string;
	/** Open find with this query: a palette hit lands with find at it (#1101 cat 13). */
	find?: string;
	/** The details box, which the page opens and then drops from the address. */
	box?: BoxSection;
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

const boxSection = (id: unknown) => BOX_SECTIONS.find((s) => s === id);

/**
 * `panel=thread` once named a tab of the thread's details. Those are in the box now, so such an
 * address opens the box; one that also named a second pane opens that pane.
 */
function withoutDetails(
	search: Record<string, unknown>,
): Record<string, unknown> {
	const { split, section } = search;
	const at = split === "thread" ? { ...search, split: undefined } : search;
	if (at.panel !== "thread") return at;
	if (section === "threads") return { ...at, section: "sub-agents" };
	if (typeof section === "string" && /^(pull-requests|sub-agent)/.test(section))
		return at;
	const rest = { ...at, section: undefined, split: undefined };
	return PANEL_IDS.some((p) => p === at.split)
		? { ...rest, panel: at.split }
		: {
				...rest,
				panel: undefined,
				box: boxSection(section) ?? "workspace",
			};
}

export function panelSearchOf(raw: Record<string, unknown>): PanelSearch {
	const search = withoutDetails(panelLink(raw));
	const box = boxSection(search.box);
	const panel = PANEL_IDS.find((p) => p === search.panel);
	const line = Number(search.line);
	const turn = search.turn === undefined ? Number.NaN : Number(search.turn);
	const scope = DIFF_SCOPES.find((s) => s === search.scope);
	const split = PANEL_IDS.find((p) => p === search.split);
	return {
		// The router lays this over the raw address, so a name that moved is cleared in words.
		...(raw.panel === "thread" || raw.split === "thread"
			? { panel: undefined, section: undefined, split: undefined }
			: {}),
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
		...(typeof search.page === "string" &&
		search.page.length <= 300 &&
		parseEventKey(search.page)
			? { page: search.page }
			: {}),
		...(typeof search.command === "string" && UUID.test(search.command)
			? { command: search.command }
			: {}),
		...(typeof search.find === "string" && search.find
			? { find: search.find.slice(0, 200) }
			: {}),
		...(box ? { box } : {}),
	};
}

/** The kind tab's name. Only a project has one: a schedule is a row of the details box. */
export const KIND_TAB: Record<ThreadContextKind, string | null> = {
	schedule: null,
	project: "Project",
	none: null,
};
