// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { DockviewApi } from "dockview-react";
import { randomId } from "@/lib/random-id";
import { dockOf, PANEL, placesOf } from "./dock-places";
import {
	closeTabs,
	keepTab,
	markUsed,
	NO_TABS,
	type OpenAsk,
	openIn,
	reopen,
	type TabsState,
} from "./dock-tabs";
import {
	type DockNode,
	type DockTab,
	layoutOf,
	oneGroup,
	readLayout,
	writeLayout,
} from "./panel-layout";

/** The least a group can be before the panel shows one group at a time. */
export const GROUP_MIN = { width: 230, height: 160 } as const;

export interface DockView extends TabsState {
	/** The tab with the panel's focus; null when none is open. */
	active: string | null;
	/** The tab each group on screen shows, the active one first. */
	shown: readonly string[];
	/** More than one group, whether or not all fit. */
	split: boolean;
}

export interface DockStore {
	/** Whether its tabs drag and split; off, it is one row that keeps its order. */
	movable: () => boolean;
	view: () => DockView;
	subscribe: (listener: () => void) => () => void;
	/** Draws the layout into a dock; the returned function lets go of it. */
	attach: (api: DockviewApi) => () => void;
	open: (ask: OpenAsk) => string;
	show: (id: string) => void;
	keep: (id: string) => void;
	close: (ids: readonly string[]) => void;
	/** Undoes the last close, or the one that closed `id`. */
	undo: (id?: string) => void;
	move: (id: string, by: -1 | 1) => void;
	/** Moves a tab into a group of its own, to the right. */
	split: (id: string) => void;
	/** The ids in the same group, in the order of its row. */
	row: (id: string) => readonly string[];
	/** The dock's new size: one group at a time where two are too small, or the split back. */
	resize: (width: number, height: number) => void;
	/** A phone shows one group whatever its size; the split waits for a wider window. */
	alone: (on: boolean) => void;
}

/** One thread's tabs: what each is, where it sits, and what was closed. It lives without a dock drawn. */
export function createDock(o: {
	threadId: string;
	/** Whether a list or a link opens a temporary tab. */
	glances: () => boolean;
	movable: () => boolean;
	/** What a screen reader hears when a tab opens or closes. */
	title: (tab: DockTab) => string;
}): DockStore {
	const stored = readLayout(o.threadId);
	const saved = o.movable() ? stored : oneGroup(stored);
	let places = saved.dock;
	let state: TabsState = {
		...NO_TABS,
		tabs: saved.tabs,
		used: saved.tabs.map((t) => t.id),
	};
	let active: string | null = saved.active ?? saved.tabs[0]?.id ?? null;
	let api: DockviewApi | null = null;
	let quiet = false;
	let alone = false;
	/** Splits asked for before the dock had a size to split. */
	let waiting: (() => void)[] = [];
	const listeners = new Set<() => void>();

	const shownNow = (): string[] => {
		if (!api) return active ? [active] : [];
		const on = api.groups
			.filter((g) => g.api.isVisible)
			.flatMap((g) => g.activePanel?.id ?? []);
		return [...on].sort((a, b) => Number(b === active) - Number(a === active));
	};
	const read = (): DockView => ({
		...state,
		active,
		shown: shownNow(),
		split: (api?.groups.length ?? 1) > 1,
	});
	let view = read();
	const changed = () => {
		if (quiet) return;
		if (api) places = api.totalPanels ? placesOf(api) : null;
		view = read();
		writeLayout(o.threadId, {
			v: 1,
			tabs: [...state.tabs],
			dock: places,
			...(active ? { active } : {}),
		});
		for (const l of listeners) l();
	};
	/** Several steps in the dock, told once. */
	const once = (run: () => void) => {
		quiet = true;
		try {
			run();
		} finally {
			quiet = false;
		}
		changed();
	};

	const add = (id: string, at?: { group?: string; index?: number }) => {
		const tab = state.tabs.find((t) => t.id === id);
		if (!api || !tab || api.getPanel(id)) return;
		const group = (at?.group && api.getGroup(at.group)) || api.activeGroup;
		api.addPanel({
			id,
			title: o.title(tab),
			...PANEL,
			renderer: "always",
			...(group
				? {
						position: {
							referenceGroup: group.id,
							...(at?.index === undefined
								? {}
								: { index: Math.min(at.index, group.panels.length) }),
						},
					}
				: {}),
		});
	};
	const remove = (id: string) => {
		const panel = api?.getPanel(id);
		if (panel) api?.removePanel(panel);
	};
	const where = (id: string) => {
		const panel = api?.getPanel(id);
		const group = panel?.api.group;
		return {
			group: group?.id ?? "1",
			index: group
				? group.panels.findIndex((p) => p.id === id)
				: state.tabs.findIndex((t) => t.id === id),
		};
	};
	const row = (id: string): readonly string[] =>
		api?.getPanel(id)?.api.group.panels.map((p) => p.id) ??
		state.tabs.map((t) => t.id);

	/** One group at a time where two would be too small; the split comes back with the room. */
	const fit = () => {
		if (!api || api.groups.length < 2) return;
		const now = placesOf(api);
		const room =
			!alone && (!now || roomFor(now.root, now.across, api.width, api.height));
		const panel = api.activePanel;
		if (room && api.hasMaximizedGroup()) api.exitMaximizedGroup();
		else if (!room && panel && !panel.api.isMaximized())
			api.maximizeGroup(panel);
	};

	const show = (id: string) => {
		if (!state.tabs.some((t) => t.id === id)) return;
		once(() => {
			active = id;
			state = markUsed(state, id);
			api?.getPanel(id)?.api.setActive();
			fit();
		});
	};

	const split: DockStore["split"] = (id) => {
		if (!o.movable()) return;
		if (!api || api.width <= 0) {
			waiting.push(() => split(id));
			return;
		}
		const panel = api.getPanel(id);
		if (!panel || row(id).length < 2) return;
		once(() => {
			state = keepTab(state, id);
			panel.api.moveTo({
				group: panel.api.group,
				position: "right",
			});
			active = id;
			fit();
		});
	};

	return {
		movable: o.movable,
		view: () => view,
		subscribe: (l) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		attach: (next) => {
			api = next;
			once(() => {
				// Tabs closed or opened with no dock drawn have no true place yet.
				const from = dockOf(
					layoutOf({ v: 1, tabs: state.tabs, dock: places }),
					active,
				);
				try {
					if (from) next.fromJSON(from);
				} catch {
					// Unreadable to the library: every tab goes in one group.
					next.clear();
				}
				for (const t of state.tabs) add(t.id);
				if (active) next.getPanel(active)?.api.setActive();
				fit();
			});
			const off = [
				// Groups sit side by side; a drag cannot stack them.
				next.onWillShowOverlay((e) => {
					if (e.position === "top" || e.position === "bottom")
						e.preventDefault();
				}),
				next.onDidActivePanelChange(() => {
					if (quiet) return;
					active = next.activePanel?.id ?? null;
					if (active) state = markUsed(state, active);
					fit();
					changed();
				}),
				// Moved by hand, a glance stays.
				next.onDidMovePanel((e) => {
					state = keepTab(state, e.panel.id);
				}),
				next.onDidLayoutChange(() => {
					fit();
					changed();
				}),
			];
			return () => {
				for (const d of off) d.dispose();
				if (api === next) api = null;
			};
		},
		open: (ask) => {
			const beside = active ? row(active) : [];
			const made = openIn(state, ask, {
				id: randomId(),
				beside,
				glances: o.glances(),
			});
			const was = made.replaces ? where(made.replaces) : undefined;
			once(() => {
				state = made.state;
				active = made.id;
				add(made.id, was);
				if (made.replaces) remove(made.replaces);
				api?.getPanel(made.id)?.api.setActive();
				fit();
			});
			return made.id;
		},
		show,
		keep: (id) => {
			state = keepTab(state, id);
			changed();
		},
		close: (ids) => {
			const next = closeTabs(state, ids, where);
			if (next === state) return;
			// The neighbour that takes its place, as the row reads.
			const beside = active ? row(active) : [];
			const from = active ? beside.indexOf(active) : -1;
			const heir =
				beside.slice(from + 1).find((id) => !ids.includes(id)) ??
				beside
					.slice(0, Math.max(from, 0))
					.reverse()
					.find((id) => !ids.includes(id));
			once(() => {
				state = next;
				for (const id of ids) remove(id);
				if (!active || ids.includes(active))
					active = heir ?? api?.activePanel?.id ?? state.used[0] ?? null;
				if (active) api?.getPanel(active)?.api.setActive();
				fit();
			});
		},
		undo: (id) => {
			const { state: next, back } = reopen(state, id);
			if (!back.length) return;
			once(() => {
				state = next;
				for (const c of back) add(c.tab.id, c);
				active = back[0]?.tab.id ?? active;
				if (active) api?.getPanel(active)?.api.setActive();
				fit();
			});
		},
		move: (id, by) => {
			const panel = api?.getPanel(id);
			const at = row(id).indexOf(id) + by;
			if (!panel || at < 0 || at >= row(id).length) return;
			once(() => panel.api.moveTo({ group: panel.api.group, index: at }));
		},
		split,
		row,
		alone: (on) => {
			if (alone === on) return;
			alone = on;
			if (api) once(fit);
		},
		resize: (width, height) => {
			if (!api || width <= 0 || height <= 0) return;
			const one = api.hasMaximizedGroup();
			quiet = true;
			// Folded, only the group on screen would take the new size and the split would lose its shares.
			if (one) api.exitMaximizedGroup();
			api.layout(width, height);
			fit();
			quiet = false;
			if (api.hasMaximizedGroup() !== one) changed();
			const asked = waiting;
			waiting = [];
			if (!asked.length) return;
			const was = active;
			for (const run of asked) run();
			// The split keeps the tab that was shown in front.
			if (was) show(was);
		},
	};
}

/** Whether every group of a layout keeps its least size in a panel this big. */
export function roomFor(
	node: DockNode,
	across: boolean,
	width: number,
	height: number,
): boolean {
	if (!("split" in node))
		return width >= GROUP_MIN.width && height >= GROUP_MIN.height;
	const all = node.split.reduce((n, c) => n + c.size, 0);
	return node.split.every((c) =>
		roomFor(
			c,
			!across,
			across ? (width * c.size) / all : width,
			across ? height : (height * c.size) / all,
		),
	);
}

export const tabIn = (view: DockView, id: string): DockTab | undefined =>
	view.tabs.find((t) => t.id === id);
