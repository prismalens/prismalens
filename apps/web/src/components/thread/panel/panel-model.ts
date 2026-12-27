// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadContextKind } from "@prismalens/wire";
import { type AnyHost, hostSession } from "@/lib/host/session";
import { panelLink } from "./panel-places";

/** The panes as the URL names them (#1024); none open shows the details card (sheet §3). */
export const PANEL_IDS = [
	"kind",
	"pull-requests",
	"sub-agents",
	"changes",
	"files",
	"browser",
	"command",
	"new",
] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/**
 * How each pane sits in the panel (#1101 categories 16 and 21): `wide` panes widen it when
 * they open, until the user narrows it there; `tile` panes can sit under another.
 */
export const PANE_VIEW: Readonly<
	Record<PanelId, { wide: boolean; tile: boolean }>
> = {
	kind: { wide: false, tile: true },
	"pull-requests": { wide: false, tile: true },
	"sub-agents": { wide: false, tile: true },
	changes: { wide: true, tile: true },
	files: { wide: false, tile: true },
	browser: { wide: false, tile: true },
	command: { wide: true, tile: false },
	new: { wide: false, tile: false },
};

const WIDE_KEY = "pl.panel.wide.";

/** Whether a pane widens the panel: its default until the user widens or narrows it there. */
export function paneWide(id: PanelId): boolean {
	try {
		const v = localStorage.getItem(WIDE_KEY + id);
		return v === null ? PANE_VIEW[id].wide : v === "1";
	} catch {
		return PANE_VIEW[id].wide;
	}
}

export function rememberPaneWide(id: PanelId, wide: boolean): void {
	try {
		localStorage.setItem(WIDE_KEY + id, wide ? "1" : "0");
	} catch {}
}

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
 * tabs of their own now; an address for the rest opens the pane tiled under it, else the details box.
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
	const panel = PANEL_IDS.find(
		(p) => p === search.panel && (p !== "command" || !!command),
	);
	const line = Number(search.line);
	const turn = search.turn === undefined ? Number.NaN : Number(search.turn);
	const scope = DIFF_SCOPES.find((s) => s === search.scope);
	const split = PANEL_IDS.find((p) => p === search.split && p !== "command");
	return {
		// The router lays this over the raw address, so a name nothing draws is cleared in words.
		...(raw.panel === undefined
			? {}
			: { panel: undefined, section: undefined, split: undefined }),
		...(panel ? { panel } : {}),
		...(command ? { command } : {}),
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

export interface PanelTab {
	id: PanelId;
	label: string;
	/** Items in the tab that need a look (flagged content): a dot and a count for screen readers. */
	flagged?: number;
}

const NEW_TAB: PanelTab = { id: "new", label: "New tab" };

/** Which panes show: one with nothing in it is absent, never disabled. */
export function panelTabs(o: {
	kind: ThreadContextKind | null;
	pullRequests?: boolean;
	subagents?: boolean;
	changes: boolean;
	browser: boolean;
	files?: boolean;
	/** A command read whole, while it is the shown pane. */
	command?: boolean;
	/** The New tab page, while it is the shown pane. */
	newTab?: boolean;
}): PanelTab[] {
	const kind = o.kind ? KIND_TAB[o.kind] : null;
	return [
		...(kind ? [{ id: "kind" as const, label: kind }] : []),
		...(o.pullRequests
			? [{ id: "pull-requests" as const, label: "Pull requests" }]
			: []),
		...(o.subagents
			? [{ id: "sub-agents" as const, label: "Sub-agents" }]
			: []),
		...(o.changes ? [{ id: "changes" as const, label: "Changes" }] : []),
		...(o.files ? [{ id: "files" as const, label: "Files" }] : []),
		...(o.browser ? [{ id: "browser" as const, label: "Browser" }] : []),
		...(o.command ? [{ id: "command" as const, label: "Command" }] : []),
		...(o.newTab ? [NEW_TAB] : []),
	];
}

/** The tab to show: the asked one when it exists, else the first. */
export function shownTab(tabs: PanelTab[], asked: PanelId | undefined) {
	return tabs.find((t) => t.id === asked)?.id ?? tabs[0]?.id ?? null;
}

const LAST_KEY = "pl.panel.tab.";
const LAYOUT_KEY = "pl.panel.layout.";

/** The last tab per thread, so the panel reopens where it was (URL first, then this). */
export function rememberTab(
	host: AnyHost,
	threadId: string,
	tab: PanelId,
): void {
	if (tab === "new" || tab === "command") return;
	try {
		localStorage.setItem(hostSession(host).key(LAST_KEY + threadId), tab);
	} catch {}
}

export function rememberedTab(
	host: AnyHost,
	threadId: string,
): PanelId | undefined {
	try {
		const v = localStorage.getItem(hostSession(host).key(LAST_KEY + threadId));
		return PANEL_IDS.find((p) => p === v);
	} catch {
		return undefined;
	}
}

/** A thread's panes (#1101 category 21): what was open, tiled and split, so they come back with it. */
export interface PaneLayout {
	split: PanelId | null;
	/** The top pane's share of the panel's height, 0.2 to 0.8. */
	ratio: number;
	/** Panes the pane menu opened that are not shown by default. */
	opened: PanelId[];
	/** Tabs closed from their menu; opening one again brings it back (#1127). */
	closed: PanelId[];
	/** The tab order the person moved them into; ids not in it keep their place after. */
	order: PanelId[];
	browserUrl: string | null;
}

export const DEFAULT_LAYOUT: PaneLayout = {
	split: null,
	ratio: 0.5,
	opened: [],
	closed: [],
	order: [],
	browserUrl: null,
};

export function rememberLayout(
	host: AnyHost,
	threadId: string,
	layout: PaneLayout,
): void {
	try {
		localStorage.setItem(
			hostSession(host).key(LAYOUT_KEY + threadId),
			JSON.stringify(layout),
		);
	} catch {}
}

export function rememberedLayout(host: AnyHost, threadId: string): PaneLayout {
	try {
		const raw = JSON.parse(
			localStorage.getItem(hostSession(host).key(LAYOUT_KEY + threadId)) ??
				"null",
		) as Partial<PaneLayout> | null;
		if (!raw || typeof raw !== "object") return DEFAULT_LAYOUT;
		const ids = (v: unknown) =>
			Array.isArray(v)
				? v.filter((x): x is PanelId => PANEL_IDS.some((p) => p === x))
				: [];
		const ratio = Number(raw.ratio);
		return {
			split: ids([raw.split])[0] ?? null,
			ratio: ratio >= 0.2 && ratio <= 0.8 ? ratio : 0.5,
			opened: ids(raw.opened),
			closed: ids(raw.closed),
			order: ids(raw.order),
			browserUrl: typeof raw.browserUrl === "string" ? raw.browserUrl : null,
		};
	} catch {
		return DEFAULT_LAYOUT;
	}
}

/** The tabs a person kept, in the order they moved them, else the New tab page; `keep` stays even when closed. */
export function arrangeTabs(
	tabs: PanelTab[],
	layout: Pick<PaneLayout, "closed" | "order">,
	keep: readonly (PanelId | undefined)[] = [],
): PanelTab[] {
	const rank = (id: PanelId) => {
		const i = layout.order.indexOf(id);
		return i < 0 ? layout.order.length : i;
	};
	const kept = tabs
		.filter((t) => !layout.closed.includes(t.id) || keep.includes(t.id))
		.map((t, i) => ({ t, i }))
		.sort((a, b) => rank(a.t.id) - rank(b.t.id) || a.i - b.i)
		.map(({ t }) => t);
	return kept.length ? kept : [NEW_TAB];
}

/** The order after moving `id` one place left (-1) or right (1) among `shown`. */
export function movedOrder(
	shown: readonly PanelId[],
	id: PanelId,
	by: -1 | 1,
): PanelId[] {
	const out = [...shown];
	const i = out.indexOf(id);
	const j = i + by;
	if (i < 0 || j < 0 || j >= out.length) return out;
	[out[i], out[j]] = [out[j] as PanelId, id];
	return out;
}

/** Where the panel lands after `closing` tabs: the pane on top, and the split under it. */
export function afterClose(o: {
	tabs: readonly PanelId[];
	shown: PanelId | undefined;
	split: PanelId | undefined;
	closing: readonly PanelId[];
}): { panel: PanelId | null; split: PanelId | undefined } {
	const kept = o.tabs.filter((t) => !o.closing.includes(t));
	const panel =
		o.shown && !o.closing.includes(o.shown) ? o.shown : (kept[0] ?? null);
	// A split whose tab closed, or that moved up to the top, leaves the split.
	const split =
		o.split && !o.closing.includes(o.split) && o.split !== panel
			? o.split
			: undefined;
	return { panel, split };
}
