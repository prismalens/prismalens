// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { parseEventKey, type ThreadContextKind } from "@prismalens/wire";
import { panelLink } from "./panel-places";

/** The panes as the URL names them (#1024); `new` is the empty panel. */
export const PANEL_IDS = [
	"kind",
	"pull-requests",
	"sub-agents",
	"changes",
	"files",
	"browser",
	"page",
	"command",
	"new",
] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** The diff, a page and a whole command widen the panel when they show (#1101 category 16); the rest keep the person's width. */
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
 * opens a second tab behind the shown one. `?panel=<tab type>&key=` names a thing (`panelLink`).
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
	/** The Command pane's command: the ask that wants to run it. */
	command?: string;
	/** Open find with this query: a palette hit lands with find at it (#1101 cat 13). */
	find?: string;
	/** The details box, which the page opens and then drops from the address. */
	box?: BoxSection;
}

const boxSection = (id: unknown) => BOX_SECTIONS.find((s) => s === id);

/**
 * `panel=thread` once named a tab of the thread's details. Its pull requests and sub-agents are
 * tabs of their own now; an address for the rest opens the thread, or its `split` tab.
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
	const rest = { ...search, section: undefined, split: undefined };
	return PANEL_IDS.some((p) => p === split)
		? { ...rest, panel: split }
		: {
				...rest,
				panel: undefined,
				box: boxSection(section) ?? "workspace",
			};
}

export function panelSearchOf(raw: Record<string, unknown>): PanelSearch {
	const search = withoutDetails(panelLink(raw));
	const box = boxSection(search.box);
	const command =
		search.panel === "command" && typeof search.command === "string"
			? search.command
			: "";
	const page =
		typeof search.page === "string" &&
		search.page.length <= 300 &&
		parseEventKey(search.page)
			? search.page
			: "";
	const panel = PANEL_IDS.find(
		(p) =>
			p === search.panel &&
			(p !== "command" || !!command) &&
			(p !== "page" || !!page),
	);
	const line = Number(search.line);
	const turn = search.turn === undefined ? Number.NaN : Number(search.turn);
	const scope = DIFF_SCOPES.find((s) => s === search.scope);
	const split = PANEL_IDS.find(
		(p) => p === search.split && p !== "command" && p !== "page",
	);
	return {
		// The router lays this over the raw address, so a name nothing draws is cleared in words.
		...(raw.panel === undefined
			? {}
			: { panel: undefined, section: undefined, split: undefined }),
		...(panel ? { panel } : {}),
		...(command ? { command } : {}),
		...(page ? { page } : {}),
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
		...(box ? { box } : {}),
	};
}

/** The kind tab's name. Only a project has one: a schedule is a row of the details box. */
export const KIND_TAB: Record<ThreadContextKind, string | null> = {
	schedule: null,
	project: "Project",
	none: null,
};
