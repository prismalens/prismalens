// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { useLocation, useNavigate } from "@tanstack/react-router";
import {
	startTransition,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createDock, type DockStore, type DockView } from "./dock-store";
import type { OpenAsk } from "./dock-tabs";
import { searchOfTab, tabsOf } from "./open-tab";
import type { DockTab } from "./panel-layout";
import type { PanelSearch } from "./panel-model";
import { panelTabOf } from "./panel-tabs";

/** The panel's part of the URL; a value left out is cleared. */
const CLOSED = {
	panel: undefined,
	section: undefined,
	path: undefined,
	line: undefined,
	scope: undefined,
	turn: undefined,
	view: undefined,
	split: undefined,
} as const satisfies Partial<Record<keyof PanelSearch, undefined>>;
const FIELDS = Object.keys(CLOSED) as (keyof typeof CLOSED)[];

/** Only the panel's fields, without a split: where one tab is. */
const placeIn = ({ split: _, find: __, ...at }: PanelSearch): PanelSearch => at;
const keyOf = (s: PanelSearch) =>
	JSON.stringify(FIELDS.map((f) => s[f] ?? null));
const sameScope = (a: PanelSearch, b: PanelSearch) =>
	(a.scope ?? "all") === (b.scope ?? "all") && a.turn === b.turn;

declare module "@tanstack/react-router" {
	interface HistoryState {
		/** Counts the addresses the panel asked for itself. */
		panelNav?: number | undefined;
	}
}

interface TabPlace {
	search: PanelSearch;
	/** The Steps row a file was opened from. */
	origin?: string;
}

export interface OpenHow {
	from?: OpenAsk["from"];
	origin?: string;
	another?: boolean;
	/** An address that arrived, not a person's press: a glance stays a glance. */
	arrives?: boolean;
}

export interface Panel {
	dock: DockStore;
	view: DockView;
	open: boolean;
	/** Opens the panel at a thing, or at its empty page for `new`. */
	show: (search: PanelSearch, how?: OpenHow) => void;
	/** Moves inside an open tab: its scope, its file, its line. */
	moveTo: (tabId: string, search: PanelSearch) => void;
	placeOf: (tab: DockTab) => TabPlace;
	close: () => void;
	toggle: () => void;
	/** Opens the panel at its last tab when it is closed; safe to call after the panel is gone. */
	reveal: () => void;
	/** The tab a person just opened, for its body to take focus. */
	focus: { id: string } | null;
	/** Puts focus back where the last tab was opened from; false when that is gone. */
	leave: () => boolean;
}

/**
 * A thread's panel. The dock holds what is open; the URL names the panel's shown tab and where it
 * is in it. An address that arrives (a link, Back) moves the dock; a tab picked in the dock moves
 * the address.
 */
export function usePanel(o: {
	threadId: string;
	search: PanelSearch;
	glances: () => boolean;
}): Panel {
	const { threadId, search } = o;
	const navigate = useNavigate();
	const latest = useRef(o);
	latest.current = o;
	const [dock] = useState(() =>
		createDock({
			threadId,
			glances: () => latest.current.glances(),
			title: (tab) => panelTabOf(tab.type).label,
		}),
	);
	const view = useSyncExternalStore(dock.subscribe, dock.view, dock.view);
	const [places, setPlaces] = useState<ReadonlyMap<string, TabPlace>>(
		() => new Map(),
	);
	const placesNow = useRef(places);
	const put = useCallback((id: string, at: TabPlace) => {
		const next = new Map(placesNow.current).set(id, at);
		placesNow.current = next;
		setPlaces(next);
	}, []);
	const at = (tab: DockTab): TabPlace =>
		placesNow.current.get(tab.id) ?? { search: searchOfTab(tab) ?? {} };
	const placeOf = useRef(at);

	const [focus, setFocus] = useState<{ id: string } | null>(null);
	const cameFrom = useRef<HTMLElement | null>(null);
	const open = !!search.panel;
	const openNow = useRef(open);
	/** The address this page last asked for, or was given. */
	const address = useRef(keyOf(search));
	const busy = useRef(false);
	const sent = useRef(0);
	const go = useCallback(
		(next: PanelSearch, push: boolean) => {
			address.current = keyOf(next);
			openNow.current = !!next.panel;
			sent.current += 1;
			const panelNav = sent.current;
			// A tab's first draw yields to the click that opened it (#1130).
			startTransition(
				() =>
					void navigate({
						to: ".",
						search: (s: Record<string, unknown>) => ({
							...s,
							...CLOSED,
							...next,
						}),
						state: { panelNav },
						replace: !push,
					}),
			);
		},
		[navigate],
	);

	/** Opens the thing a search names in the dock; its tab, or null for the empty page. */
	const take = useCallback(
		(next: PanelSearch, how: OpenHow): DockTab | null => {
			const [ref, under] = tabsOf(next);
			if (!ref) return null;
			const asked = placeIn(next);
			const plain = searchOfTab(ref) ?? {};
			const inside = keyOf(asked) !== keyOf(plain);
			const same = dock
				.view()
				.tabs.filter((t) => t.type === ref.type && t.key === ref.key);
			// A link into a scope never changes the scope the person set in another view.
			const fits = inside
				? same.filter((t) => sameScope(placeOf.current(t).search, asked))
				: same;
			const another = how.another || (same.length > 0 && !fits.length);
			busy.current = true;
			try {
				const used = dock.view().used;
				const fit = used.find((id) => fits.some((t) => t.id === id));
				if (fit && !another) dock.show(fit);
				const id =
					fit && how.arrives
						? fit
						: dock.open({
								...ref,
								from: how.from ?? "list",
								...(another ? { another } : {}),
							});
				const tab = dock.view().tabs.find((t) => t.id === id) ?? null;
				if (inside || !placesNow.current.has(id))
					put(id, {
						search: asked,
						...(how.origin ? { origin: how.origin } : {}),
					});
				if (under) {
					// An old address that named two panes opens both as tabs.
					dock.open({ ...under, from: "key" });
					dock.show(id);
				}
				return tab;
			} finally {
				busy.current = false;
			}
		},
		[dock, put],
	);

	const show = useCallback(
		(next: PanelSearch, how: OpenHow = {}) => {
			const had = new Set(dock.view().tabs.map((t) => t.id));
			const from = document.activeElement;
			if (
				from instanceof HTMLElement &&
				from !== document.body &&
				!from.closest("#thread-panel, [data-float]")
			)
				cameFrom.current = from;
			const tab = take(next, how);
			if (tab) setFocus({ id: tab.id });
			go(
				tab ? placeOf.current(tab).search : { panel: "new" },
				!openNow.current || (!!tab && !had.has(tab.id)),
			);
		},
		[dock, take, go],
	);
	const close = useCallback(() => {
		if (openNow.current) go({}, false);
	}, [go]);
	const moveTo = useCallback(
		(id: string, next: PanelSearch) => {
			const tab = dock.view().tabs.find((t) => t.id === id);
			if (!tab) return;
			const { origin } = placeOf.current(tab);
			const to = { ...placeIn(next), panel: panelOf(tab) };
			put(id, { search: to, ...(origin ? { origin } : {}) });
			if (dock.view().active === id) go(to, false);
		},
		[dock, go, put],
	);
	const toggle = useCallback(() => {
		if (openNow.current) return close();
		const { active, tabs } = dock.view();
		const tab = tabs.find((t) => t.id === active);
		go(tab ? placeOf.current(tab).search : { panel: "new" }, true);
	}, [dock, go, close]);
	const reveal = useCallback(() => {
		if (!openNow.current) toggle();
	}, [toggle]);

	// The dock moved: a tab picked, closed, reopened or dragged.
	useEffect(() => {
		let had = dock.view().tabs.length;
		return dock.subscribe(() => {
			const { tabs, active } = dock.view();
			const emptied = had > 0 && !tabs.length;
			had = tabs.length;
			if (busy.current || !openNow.current) return;
			if (emptied) return close();
			const tab = tabs.find((t) => t.id === active);
			if (!tab) return;
			const to = placeOf.current(tab).search;
			if (keyOf(to) !== address.current) go(to, false);
		});
	}, [dock, go, close]);

	const leave = useCallback(() => {
		const to = cameFrom.current;
		cameFrom.current = null;
		if (!to?.isConnected) return false;
		to.focus({ preventScroll: true });
		return document.activeElement === to;
	}, []);

	// The address moved: a link, Back or a reload. One this page asked for has moved the dock already.
	const panelNav = useLocation({ select: (l) => l.state?.panelNav ?? 0 });
	const seen = useRef<number | null>(null);
	const given = keyOf(search);
	const searchNow = useRef(search);
	searchNow.current = search;
	useEffect(() => {
		const first = seen.current === null;
		const mine = panelNav > (seen.current ?? 0);
		seen.current = Math.max(seen.current ?? 0, panelNav);
		sent.current = Math.max(sent.current, seen.current);
		if (!first && (mine || given === address.current)) return;
		const next = searchNow.current;
		address.current = given;
		openNow.current = !!next.panel;
		if (!next.panel) {
			// Back closed the panel under the keyboard: focus returns to what opened it.
			const at = document.activeElement;
			if (!first && (at === document.body || at?.closest("#thread-panel")))
				leave();
			return;
		}
		const tab = take(next, { from: "link", arrives: true });
		const active =
			tab ?? dock.view().tabs.find((t) => t.id === dock.view().active);
		// An old address, or the empty page over open tabs, becomes the shown tab's own.
		if (active) {
			const to = placeOf.current(active).search;
			if (keyOf(to) !== given) go(to, false);
		}
	}, [given, panelNav, dock, take, go, leave]);

	return {
		dock,
		view,
		open,
		show,
		moveTo,
		placeOf: at,
		close,
		toggle,
		reveal,
		focus,
		leave,
	};
}

const panelOf = (tab: DockTab): PanelSearch["panel"] => {
	const { pane } = panelTabOf(tab.type);
	return pane === "terminal" ? undefined : pane;
};
