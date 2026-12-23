// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Design experiment: the right panel as tabs a person opens, moves, splits and closes. One call opens any
// of them: openTab({ type, key, title, params }). The URL names the shown tab, so every link still lands.
import { type DockviewApi, DockviewReact, type IDockviewHeaderActionsProps, type IDockviewPanelHeaderProps, type IDockviewPanelProps } from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import { Bot, ChevronDown, Copy, FileDiff, FileText, FolderTree, GitPullRequest, Globe, History, Maximize2, Minimize2, Plus, SquareTerminal, Undo2, X } from "lucide-react";
import { createContext, type KeyboardEvent, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { ContextMenuAt, Menu, type MenuEntry, useContextTrigger } from "@/components/kit/Menu";
import { LayoutToggles } from "@/components/shell/LayoutToggles";
import { useRightPanelWidth } from "@/components/shell/PanelShell";
import { type PanelSearch, panelSearchOf } from "@/components/thread/panel/panel-model";
import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

/** Every kind of tab the panel can hold. `plus`: a person can open one from `+`, as many as they like. */
export const TAB_TYPES = {
	changes: { label: "Changes", icon: FileDiff, plus: true },
	files: { label: "Files", icon: FolderTree, plus: true },
	file: { label: "File", icon: FileText, plus: false },
	browser: { label: "Browser", icon: Globe, plus: true },
	terminal: { label: "Terminal", icon: SquareTerminal, plus: false },
	"pull-request": { label: "Pull request", icon: GitPullRequest, plus: true },
	"sub-agents": { label: "Sub-agents", icon: Bot, plus: true },
	"sub-agent": { label: "Sub-agent", icon: Bot, plus: false },
	runs: { label: "Runs", icon: History, plus: true },
} as const;
export type TabType = keyof typeof TAB_TYPES;
export interface Tab {
	type: TabType;
	/** What it shows; the same type and key is the same tab. */
	key: string;
	title: string;
	/** Its own state, saved with the layout. */
	params: PanelSearch;
}
const idOf = (t: Pick<Tab, "type" | "key">) => `${t.type}:${t.key}`;

const after = (s: string | undefined, head: string) => (s?.startsWith(head) ? s.slice(head.length) : null);
/** The tab a link asks for; null when it only asks for the panel. */
export function tabOf(s: PanelSearch, name: (type: TabType, key: string) => string | undefined): Tab | null {
	const tab = (type: TabType, key: string, params: PanelSearch = {}): Tab => ({ type, key, title: name(type, key) ?? TAB_TYPES[type].label, params });
	const { split: _, ...own } = s;
	if (s.panel === "changes") return tab("changes", "", own);
	if (s.panel === "files") return s.path ? tab("file", s.path, own) : tab("files", "", own);
	if (s.panel === "browser") return tab("browser", "");
	if (s.panel === "kind") return tab("runs", "");
	const pr = after(s.section, "pull-requests:");
	if (pr) return tab("pull-request", pr);
	const sub = after(s.section, "sub-agent:");
	if (sub) return tab("sub-agent", sub);
	return s.section === "sub-agents" ? tab("sub-agents", "") : null;
}
const searchOf = (t: Tab): PanelSearch => {
	switch (t.type) {
		case "changes": return { ...t.params, panel: "changes" };
		case "files": return { panel: "files" };
		case "file": return { ...t.params, panel: "files", path: t.key };
		case "browser": return { panel: "browser" };
		case "runs": return { panel: "kind" };
		case "pull-request": return { panel: "thread", section: `pull-requests:${t.key}` };
		case "sub-agent": return { panel: "thread", section: `sub-agent:${t.key}` };
		case "sub-agents": return { panel: "thread", section: "sub-agents" };
		default: return { panel: "new" };
	}
};

/** One spelling per address, so two can be compared. */
const clean = (s: PanelSearch) => panelSearchOf(s as Record<string, unknown>);

export interface F2PanelProps {
	threadId: string;
	search: PanelSearch;
	/** Which types this thread can open, and why not. */
	can: (type: TabType) => string | null;
	/** The one object a kind opens on from `+`. */
	lead: (type: TabType) => string | undefined;
	name: (type: TabType, key: string) => string | undefined;
	mark: (type: TabType, key: string) => ReactNode;
	/** What is wrong with it, for its tooltip and the list of tabs. */
	why: (type: TabType, key: string) => string | null | undefined;
	/** The object's own menu, the same one its row offers. */
	menu: (type: TabType, key: string) => MenuEntry[];
	render: (tab: Tab, on: { set: (params: PanelSearch) => void; close: () => void }) => ReactNode;
	go: (search: PanelSearch) => void;
	onClose: () => void;
}
interface Live extends F2PanelProps {
	open: (tab: Tab, group?: string) => void;
	/** The group whose head holds Expand and Close: the one at the top right. */
	corner: string | null;
}
const LiveCtx = createContext<Live | null>(null);
const useLive = () => useContext(LiveCtx) as Live;

const KEY = "f2panel.";
/** A group keeps room for one readable tab beside its buttons. */
const NARROWEST = 230;
/** A tab shrinks to this before the strip starts to scroll, and grows to `WIDEST`. */
const NARROW_TAB = 128;
const WIDEST = 220;
/** Every tab is one width, picked so whole tabs fill the strip: none is ever cut at its edge. */
function fit(head: Element) {
	const strip = head.querySelector<HTMLElement>(".dv-tabs-container");
	const room = (strip?.clientWidth ?? 0) + (head.querySelector(".dv-void-container")?.clientWidth ?? 0);
	const count = strip?.querySelectorAll(".dv-tab").length ?? 0;
	if (!strip || !count || !room) return;
	const whole = Math.max(1, Math.floor(room / NARROW_TAB));
	const width = `${Math.floor(Math.min(WIDEST, room / Math.min(count, whole)))}px`;
	if (strip.style.getPropertyValue("--tab-w") !== width) strip.style.setProperty("--tab-w", width);
	// A narrower strip still shows the open tab.
	requestAnimationFrame(() => toView(strip, strip.querySelector(".dv-active-tab")));
}
function toView(strip: Element, tab: Element | null | undefined) {
	if (!tab) return;
	const s = strip.getBoundingClientRect();
	const at = tab.getBoundingClientRect();
	// A tab wider than the strip shows its start.
	strip.scrollLeft += at.right > s.right ? Math.min(at.right - s.right, at.left - s.left) : Math.min(0, at.left - s.left);
}

const saved = (id: string) => {
	try {
		return JSON.parse(localStorage.getItem(KEY + id) ?? "null");
	} catch {
		return null;
	}
};

const plusEntries = (live: Live, group?: string): MenuEntry[] =>
	(Object.keys(TAB_TYPES) as TabType[])
		.filter((t) => TAB_TYPES[t].plus)
		.map((type) => {
			const { label, icon } = TAB_TYPES[type];
			const why = live.can(type);
			return { id: `f2-open-${type}`, label, icon, ...(why ? { disabled: true, why } : {}), onSelect: () => live.open({ type, key: live.lead(type) ?? (type === "browser" || type === "runs" || type === "sub-agents" ? "" : crypto.randomUUID().slice(0, 8)), title: label, params: {} }, group) };
		});

/** Tabs just closed, newest last, per thread: one press brings one back with its state. */
const closed = new Map<string, Tab[]>();
const reopen = (live: Live, group?: string): MenuEntry[] => {
	const last = closed.get(live.threadId)?.at(-1);
	return last ? [{ id: "f2-reopen", label: `Reopen ${live.name(last.type, last.key) ?? last.title}`, icon: Undo2, onSelect: () => { closed.get(live.threadId)?.pop(); live.open(last, group); } }] : [];
};

const ICON_BTN = "flex size-7 shrink-0 items-center justify-center rounded-control text-text-3 outline-none hover:bg-surface-3 hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent touch:size-11";

function PaneTab({ api, containerApi, params }: IDockviewPanelHeaderProps<Tab>) {
	const live = useLive();
	const now = useRef(live);
	now.current = live;
	const { at, close, handlers } = useContextTrigger();
	const keyed = useRef(handlers);
	keyed.current = handlers;
	const [on, setOn] = useState(api.isActive);
	useEffect(() => {
		const a = api.onDidVisibilityChange((e) => setOn(e.isVisible));
		setOn(api.isVisible);
		return () => a.dispose();
	}, [api]);
	const box = useRef<HTMLDivElement>(null);
	// The dock's own tab holds focus, so the menu key is heard there.
	useEffect(() => {
		const tab = box.current?.closest(".dv-tab");
		if (!tab) return;
		const on = (e: Event) => e.target === tab && keyed.current.onKeyDown(e as never);
		tab.addEventListener("keydown", on);
		return () => tab.removeEventListener("keydown", on);
	}, []);
	// The shown tab is always in view, however many are open.
	useEffect(() => {
		if (!on) return;
		// The strip measures itself after the tab lands, so the scroll waits for it.
		const t = setTimeout(() => {
			const strip = box.current?.closest(".dv-tabs-container");
			const tab = box.current?.closest(".dv-tab");
			if (strip) toView(strip, tab);
		}, 80);
		return () => clearTimeout(t);
	}, [on]);
	const Icon = TAB_TYPES[params.type].icon;
	const title = live.name(params.type, params.key) ?? params.title;
	const panel = () => containerApi.getPanel(api.id);
	const beside = (direction: "right" | "below") => {
		const p = panel();
		if (p) api.moveTo({ group: containerApi.addGroup({ referenceGroup: p.group, direction }) });
	};
	const mates = () => panel()?.group.panels ?? [];
	const closeOthers = () => {
		const was = containerApi.toJSON();
		const on = live.threadId;
		const gone = containerApi.panels.filter((p) => p.id !== api.id);
		for (const p of [...gone]) p.api.close();
		const shown = toast({
			title: `Closed ${gone.length} ${gone.length === 1 ? "tab" : "tabs"}`,
			action: <Button size="sm" variant="secondary" data-testid="tabs-undo" onClick={() => { shown.dismiss(); if (now.current.threadId === on) containerApi.fromJSON(was); }}>Undo</Button> as never,
		});
	};
	const entries = (): MenuEntry[] => [
		...live.menu(params.type, params.key).filter((e) => e.id !== "openPanel"),
		{ id: "f2-tab-sepm", separator: true },
		{ id: "f2-tab-copy", label: "Copy title", icon: Copy, onSelect: () => void copyText(title) },
		{ id: "f2-tab-sep0", separator: true },
		{ id: "f2-tab-close", label: "Close", onSelect: () => api.close() },
		{ id: "f2-tab-others", label: "Close others", disabled: containerApi.panels.length < 2, onSelect: closeOthers },
		...reopen(live, panel()?.group.id),
		{ id: "f2-tab-sep", separator: true },
		{ id: "f2-tab-right", label: "Move to the right", disabled: mates().length < 2 || (panel()?.group.api.width ?? 0) < 2 * NARROWEST, onSelect: () => beside("right") },
		{ id: "f2-tab-below", label: "Move below", disabled: mates().length < 2, onSelect: () => beside("below") },
	];
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the tab around it takes focus and keys; this adds its menu and the middle click
		<div
			ref={box}
			{...handlers}
			onAuxClick={(e) => e.button === 1 && api.close()}
			title={[title, live.why(params.type, params.key)].filter(Boolean).join(": ")}
			data-testid="f2-tab"
			data-type={params.type}
			className={cn("group/tab relative flex h-full w-full min-w-0 items-center gap-1.5 pl-2.5 text-body", "pr-2", on ? "text-text-1" : "text-text-3 hover:text-text-1")}
		>
			{/* Close takes the mark's place, so the name keeps its room and nothing covers it. */}
			<span className="relative flex size-4 shrink-0 items-center justify-center">
			<span className={cn("flex group-hover/tab:opacity-0", on && "touch:opacity-0")}>{live.mark(params.type, params.key) ?? <Icon aria-hidden className="size-3.5" />}</span>
			<button
				type="button"
				tabIndex={-1}
				aria-label={`Close ${title}`}
				onPointerDown={(e) => e.stopPropagation()}
				onClick={(e) => { e.stopPropagation(); api.close(); }}
				className={cn("absolute -inset-0.5 flex items-center justify-center rounded-[4px] text-text-3 opacity-0 hover:bg-surface-3 hover:text-text-1 focus-visible:opacity-100 group-hover/tab:opacity-100 touch:-inset-2 touch:min-h-0!", on ? "touch:opacity-100" : "touch:hidden")}
			>
				<X aria-hidden className="size-3" />
			</button>
			</span>
			<span dir="auto" className="min-w-0 flex-1 truncate">{title}</span>
			{at && <ContextMenuAt at={at} entries={entries} label={title} onClose={close} />}
		</div>
	);
}

/** A menu row carries the tab's own mark, so two of one name differ by their state. */
const iconOf = (live: Live, t: Tab) => {
	const mark = live.mark(t.type, t.key);
	return (mark ? () => <span className="flex size-3.5 shrink-0 items-center justify-center">{mark}</span> : TAB_TYPES[t.type].icon) as typeof Plus;
};

/** `+` sits right after the tabs. */
const AddTab = ({ group }: IDockviewHeaderActionsProps) => {
	const live = useLive();
	const box = useRef<HTMLDivElement>(null);
	const [away, setAway] = useState<readonly string[]>([]);
	// Which tabs the strip has no room for, read whenever it scrolls, resizes or gains one.
	useEffect(() => {
		const strip = box.current?.closest(".dv-tabs-and-actions-container")?.querySelector(".dv-tabs-container");
		if (!strip) return;
		const read = () => {
			const s = strip.getBoundingClientRect();
			const tabs = [...strip.querySelectorAll(".dv-tab")];
			const out = group.panels.filter((_, i) => {
				const at = tabs[i]?.getBoundingClientRect();
				return !!at && (at.left < s.left - 4 || at.right > s.right + 4);
			}).map((p) => p.id);
			setAway((was) => (was.join() === out.join() ? was : out));
		};
		const sizes = new ResizeObserver(read);
		sizes.observe(strip);
		const kids = new MutationObserver(read);
		kids.observe(strip, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
		strip.addEventListener("scroll", read, { passive: true });
		read();
		return () => { sizes.disconnect(); kids.disconnect(); strip.removeEventListener("scroll", read); };
	}, [group]);
	const hidden = away.map((id) => group.panels.find((p) => p.id === id)).filter((p) => !!p);
	return (
		<div ref={box} className="flex h-full items-center pl-0.5">
			<Menu label="Open a tab" align="start" entries={[...plusEntries(live, group.id), ...(reopen(live).length ? [{ id: "f2-reopen-sep", separator: true as const }, ...reopen(live, group.id)] : [])]} trigger={<button type="button" aria-label="Open a tab" data-testid="f2-plus" className={ICON_BTN}><Plus aria-hidden className="size-4" /></button>} />
			{hidden.length > 0 && (
				<Menu
					label="Tabs out of view"
					align="end"
					entries={hidden.map((p) => { const t = p.params as unknown as Tab; return { id: `f2-tab-${p.id}`, label: [live.name(t.type, t.key) ?? t.title, live.why(t.type, t.key)].filter(Boolean).join(": "), icon: iconOf(live, t), onSelect: () => p.api.setActive() }; })}
					trigger={<button type="button" aria-label={`${hidden.length} more tabs`} title={`${hidden.length} more tabs`} data-testid="f2-more-tabs" className={cn(ICON_BTN, "w-auto! min-w-7 gap-0.5 px-1 text-meta tabular-nums touch:min-w-11")}><ChevronDown aria-hidden className="size-3.5" />{hidden.length}</button>}
				/>
			)}
		</div>
	);
};

const Corner = ({ group }: IDockviewHeaderActionsProps) => {
	const live = useLive();
	const width = useRightPanelWidth();
	if (live.corner !== group.id) return null;
	return <Ends width={width} onClose={live.onClose} />;
};
const Ends = ({ width, onClose }: { width: ReturnType<typeof useRightPanelWidth>; onClose: () => void }) => (
	<div className="flex h-full items-center gap-0.5 pr-1">
		{width.can && (
			<button type="button" aria-label={width.full ? "Restore the panel" : "Expand the panel"} aria-pressed={width.full} onClick={() => width.setFull(!width.full)} className={ICON_BTN}>
				{width.full ? <Minimize2 aria-hidden className="size-3.5" /> : <Maximize2 aria-hidden className="size-3.5" />}
			</button>
		)}
		{width.can ? <LayoutToggles place="panel" /> : <button type="button" aria-label="Close panel" onClick={onClose} className={ICON_BTN}><X aria-hidden className="size-4" /></button>}
	</div>
);

function Body({ params, api }: IDockviewPanelProps<Tab>) {
	const live = useLive();
	const box = useRef<HTMLDivElement>(null);
	// A hidden tab leaves the page, which drops its scroll; coming back restores that and its focus.
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const tops = new Map<Element, number>();
		let focused: HTMLElement | null = null;
		const onScroll = (e: Event) => api.isVisible && tops.set(e.target as Element, (e.target as Element).scrollTop);
		const onFocus = (e: FocusEvent) => { focused = e.target as HTMLElement; };
		el.addEventListener("scroll", onScroll, { capture: true, passive: true });
		el.addEventListener("focusin", onFocus);
		const seen = api.onDidVisibilityChange((e) => {
			if (!e.isVisible) return;
			const kept = [...tops];
			requestAnimationFrame(() => {
				for (const [at, top] of kept) at.scrollTop = top;
				const now = document.activeElement;
				if (focused?.isConnected && (!now || now === document.body || now.closest(".dv-tab,[data-f2-land]"))) focused.focus({ preventScroll: true });
			});
		});
		return () => {
			el.removeEventListener("scroll", onScroll, { capture: true });
			el.removeEventListener("focusin", onFocus);
			seen.dispose();
		};
	}, [api]);
	return (
		<div ref={box} className="flex h-full min-h-0 flex-col" data-testid="f2-tab-body" data-type={params.type}>
			{live.render(params, { set: (next) => api.updateParameters({ ...params, params: next }), close: () => api.close() })}
		</div>
	);
}

/** Nothing open: what can be opened, as rows. */
function Nothing() {
	const live = useLive();
	const width = useRightPanelWidth();
	return (
		<div className="flex h-full flex-col" data-testid="f2-panel-empty">
			<div className="flex h-10 shrink-0 items-center justify-end"><Ends width={width} onClose={live.onClose} /></div>
			<ul className="m-0 flex list-none flex-col px-2 py-1">
				{[...plusEntries(live), ...reopen(live)].map((e) => {
					const { icon: Icon = Plus, label, why } = e as { icon?: typeof Plus; label: string; why?: string };
					return (
						<li key={e.id}>
							<button type="button" disabled={!!why} onClick={() => (e as { onSelect: () => void }).onSelect()} className="disabled:pointer-events-none disabled:opacity-50 flex h-9 w-full items-center gap-2.5 rounded-control px-2 text-left text-body text-text-1 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-accent touch:h-11">
								<Icon aria-hidden className="size-4 text-text-3" />
								<span className="flex-1">{label}</span>
								{why && <span className="text-meta text-text-3">{why}</span>}
							</button>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

const components = { tab: Body };
const THEME = { name: "pl", className: "dockview-theme-pl" };

export default function F2Panel(props: F2PanelProps) {
	const { threadId, search, name, go, onClose } = props;
	const [dock, setDock] = useState<DockviewApi | null>(null);
	const [corner, setCorner] = useState<string | null>(null);
	const now = useRef(props);
	now.current = props;
	/** The address this panel wrote last: only one written elsewhere opens a tab. */
	const wrote = useRef("");
	const width = useRightPanelWidth();
	const open = (tab: Tab, group?: string) => {
		if (!dock) return;
		const at = dock.getPanel(idOf(tab));
		if (at) {
			if (Object.keys(tab.params).length > 1) at.api.updateParameters(tab);
			at.api.setActive();
			return;
		}
		dock.addPanel({ id: idOf(tab), component: "tab", tabComponent: "tab", title: tab.title, params: tab, ...(group ? { position: { referenceGroup: group } } : {}) });
	};
	// A tab closing changes what Reopen offers.
	const [, setTick] = useState(0);
	const live: Live = { ...props, open, corner };
	useEffect(() => {
		if (!dock) return;
		const layout = saved(threadId);
		if (layout) {
			try {
				dock.fromJSON(layout);
			} catch {
				dock.clear();
			}
		}
		const told = new Map<string, number>();
		// Too narrow for two groups, every tab stands in one; the split comes back with the room.
		let split: ReturnType<DockviewApi["toJSON"]> | null = null;
		let busy = false;
		const reshape = () => {
			const side = new Set(dock.groups.map((g) => Math.round(g.element.getBoundingClientRect().left))).size > 1;
			// The dock keeps its groups' least widths, so the room is what stands around it.
			const wide = document.getElementById("thread-panel")?.clientWidth ?? 0;
			const room = wide >= 2 * NARROWEST;
			if (busy || !wide) return;
			busy = true;
			const shown = dock.activePanel?.id;
			try {
			if (side && !room) {
				split = dock.toJSON();
				const [first, ...rest] = dock.groups;
				for (const g of rest) for (const p of [...g.panels]) if (first) p.api.moveTo({ group: first });
			} else if (split && room) {
				const now = dock.panels.map((p) => p.params as unknown as Tab);
				const was = split;
				split = null;
				dock.fromJSON(was);
				for (const p of [...dock.panels]) if (!now.some((t) => idOf(t) === p.id)) p.api.close();
				for (const t of now) if (!dock.getPanel(idOf(t))) dock.addPanel({ id: idOf(t), component: "tab", tabComponent: "tab", title: t.title, params: t });
			}
			if (shown) dock.getPanel(shown)?.api.setActive();
			} finally {
				busy = false;
			}
		};
		const heads = new ResizeObserver((all) => { for (const e of all) fit((e.target as Element).closest(".dv-tabs-and-actions-container") ?? e.target); });
		const settle = () => {
			if (busy) return;
			reshape();
			if (!split) localStorage.setItem(KEY + threadId, JSON.stringify(dock.toJSON()));
			for (const g of dock.groups) {
				const head = g.element.querySelector(".dv-tabs-and-actions-container");
				if (!head) continue;
				// Its buttons can grow without the head itself changing width.
				for (const part of [head, head.querySelector(".dv-tabs-container"), head.querySelector(".dv-void-container")]) if (part) heads.observe(part);
				requestAnimationFrame(() => fit(head));
			}
			// Setting a width is itself a layout change, so each group is told once per answer.
			const least = dock.groups.length > 1 ? NARROWEST : 0;
			for (const g of dock.groups) if (told.get(g.id) !== least) { told.set(g.id, least); g.api.setConstraints({ minimumWidth: least }); }
			const spots = dock.groups.map((g) => ({ id: g.id, at: g.element.getBoundingClientRect() }));
			spots.sort((a, b) => a.at.top - b.at.top || b.at.right - a.at.right);
			setCorner(spots[0]?.id ?? null);
		};
		settle();
		let alive = true;
		const frame = document.getElementById("thread-panel");
		let rested: ReturnType<typeof setTimeout> | undefined;
		const sized = new ResizeObserver(() => {
			// Read once the width has come to rest; the groups move a moment after their frame.
			clearTimeout(rested);
			rested = setTimeout(settle, 120);
		});
		if (frame) sized.observe(frame);
		const off = [
			dock.onDidLayoutChange(settle),
			// A dragged tab is drawn anew in its group, so focus goes with it.
			dock.onDidMovePanel(() => setTimeout(() => document.activeElement === document.body && document.querySelector<HTMLElement>("#thread-panel .dv-active-group .dv-active-tab")?.focus({ preventScroll: true }), 60)),
			dock.onDidActivePanelChange((e) => {
				const p = (e as { panel?: { params?: unknown } } | undefined)?.panel ?? dock.activePanel;
				const tab = p?.params as Tab | undefined;
				if (!tab) return;
				const next = clean(searchOf(tab));
				wrote.current = JSON.stringify(next);
				now.current.go(next);
			}),
			dock.onDidRemovePanel((p) => {
				const tab = p.params as unknown as Tab | undefined;
				// Asked after a move is over, so only a tab that is really gone counts.
				setTimeout(() => { if (alive && tab && !dock.getPanel(idOf(tab))) closed.set(threadId, [...(closed.get(threadId) ?? []).filter((t) => idOf(t) !== idOf(tab)), tab].slice(-10)); setTick((n) => n + 1); }, 0);
			}),
			// Asked once the tab is really gone; a tab moving between groups also reports a removal.
			dock.onDidRemovePanel(() => setTimeout(() => alive && dock.panels.length === 0 && now.current.onClose(), 0)),
		];
		return () => {
			alive = false;
			heads.disconnect();
			sized.disconnect();
			clearTimeout(rested);
			for (const o of off) o.dispose();
		};
	}, [dock, threadId]);
	const asked = JSON.stringify(clean(search));
	useEffect(() => {
		if (!dock || asked === wrote.current) return;
		const tab = tabOf(JSON.parse(asked) as PanelSearch, now.current.name);
		if (tab) open(tab);
		else if (dock.activePanel) {
			const next = clean(searchOf(dock.activePanel.params as unknown as Tab));
			wrote.current = JSON.stringify(next);
			go(next);
		}
	}, [dock, asked]);
	void name;
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key !== "Escape" || e.defaultPrevented) return;
		e.stopPropagation();
		if (width.full) width.setFull(false);
		else onClose();
	};
	const parts = useMemo(() => ({ tab: PaneTab }), []);
	return (
		<LiveCtx.Provider value={live}>
			<div id="thread-panel" data-testid="thread-panel" onKeyDown={onKeyDown} className="h-full min-h-0">
				<DockviewReact
					theme={THEME}
					components={components}
					tabComponents={parts as never}
					defaultTabComponent={PaneTab as never}
					watermarkComponent={Nothing}
					leftHeaderActionsComponent={AddTab}
					rightHeaderActionsComponent={Corner}
					disableFloatingGroups
					disableTabsOverflowList
					onReady={(e) => setDock(e.api)}
				/>
			</div>
		</LiveCtx.Provider>
	);
}
