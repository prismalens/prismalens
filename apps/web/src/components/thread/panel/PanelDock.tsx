// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type DockviewApi,
	DockviewReact,
	type DockviewTheme,
	type IDockviewHeaderActionsProps,
	type IDockviewPanelHeaderProps,
	type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import "./dock.css";
import { ChevronDown, X } from "lucide-react";
import {
	Activity,
	createContext,
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { KitPopover } from "@/components/kit/Popover";
import { ROW } from "@/components/kit/row";
import { Text } from "@/components/kit/Text";
import { Hint } from "@/components/shared/Hint";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { type DockStore, tabIn } from "./dock-store";
import type { DockTab } from "./panel-layout";

/** What a tab shows of itself: its thing's short name and a mark that carries its state. */
export interface TabFace {
	name: string;
	/** Drawn at 14 px. */
	icon: ReactNode;
	/** The state in words, for a screen reader and the hover. */
	state?: string;
	/** Something came in that the person has not looked at. */
	unseen?: boolean;
}

export interface PanelDockProps {
	dock: DockStore;
	face: (tab: DockTab) => TabFace;
	/** A tab's body; it draws only while its tab is on screen. */
	body: (tab: DockTab) => ReactNode;
	/** Puts a tab inside its object's surface, for its menu. */
	menu?: (tab: DockTab, el: ReactElement) => ReactNode;
	/** The `+` after a group's tabs. */
	plus: ReactNode;
	/** Expand and the panel toggles, at the end of the first row. */
	corner: ReactNode;
	/** What an open panel with no tabs shows. */
	empty: ReactNode;
	/** One group with a list of the tabs in place of their row. */
	phone?: boolean;
	/** The tab a person just opened: its body takes focus once it draws. */
	focus?: { id: string } | null;
}

const Parts = createContext<PanelDockProps | null>(null);
const useParts = () => {
	const parts = useContext(Parts);
	if (!parts) throw new Error("A dock part draws inside PanelDock");
	return parts;
};
export const useDock = (dock: DockStore) =>
	useSyncExternalStore(dock.subscribe, dock.view, dock.view);

/** Below this a group's other tabs show only their icon and mark. */
const NAMES_FROM = 560;
/** Below this, as in a split at 1280, the shown tab and the corner give each other room. */
const TIGHT = 300;
/** Widths in a tab row, in px: its padding and `+`, a tab's icon, the corner, a name worth reading. */
const ROW_FIXED = 44;
const ICON_TAB = 36;
const CORNER = 64;
const NAME = 140;
/** The shown tab keeps a readable name; past that the others fold behind a count. */
export const foldsTabs = (width: number, tabs: number, corner: boolean) =>
	width > 0 &&
	width < TIGHT &&
	tabs > 1 &&
	ROW_FIXED + NAME + ICON_TAB * (tabs - 1) + (corner ? CORNER : 0) > width;

function Tab({ api }: IDockviewPanelHeaderProps) {
	const { dock, face, menu } = useParts();
	const view = useDock(dock);
	const [width, setWidth] = useState(api.group.api.width);
	const wide = width >= NAMES_FROM;
	const [on, setOn] = useState(api.isActive);
	useEffect(() => {
		const read = () => {
			setWidth(api.group.api.width);
			setOn(api.group.activePanel?.id === api.id);
		};
		read();
		const off = [
			api.onDidDimensionsChange(read),
			api.onDidVisibilityChange(read),
			api.onDidActiveChange(read),
			api.onDidGroupChange(read),
		];
		return () => {
			for (const d of off) d.dispose();
		};
	}, [api]);
	const tab = tabIn(view, api.id);
	const f = tab && face(tab);
	const words = f
		? [f.name, f.state, f.unseen && "new"].filter(Boolean).join(", ")
		: "";
	// The library names its tab, for a screen reader, by its title.
	useEffect(() => {
		if (words) api.setTitle(words);
	}, [api, words]);
	if (!tab || !f) return null;
	const named = on || wide;
	const el = (
		// The library's own element round it is the tab; this only adds the pointer's faster ways.
		<div
			role="presentation"
			data-dock-tab={tab.id}
			data-on={on || undefined}
			// The library's element is the one stop; this only holds the menu.
			tabIndex={-1}
			data-testid={`panel-tab-${tab.type}`}
			onDoubleClick={() => dock.keep(tab.id)}
			onMouseDown={(e) => {
				// The browser's own autoscroll would start on a middle press.
				if (e.button === 1) e.preventDefault();
			}}
			onAuxClick={(e) => {
				if (e.button === 1) dock.close([tab.id]);
			}}
			className={cn(
				"group/tab relative flex h-[30px] min-w-0 items-center gap-[7px] rounded-control text-body",
				on
					? "bg-surface-2 pr-1 pl-2 text-text-1 shadow-[0_0_0_1px_var(--hairline),0_1px_2px_rgb(0_0_0/0.12)]"
					: "text-text-3 hover:text-text-1",
				on && "max-w-[200px]",
				!on && (named ? "max-w-[160px] px-2" : "w-9 justify-center"),
			)}
		>
			<span aria-hidden className="flex size-3.5 shrink-0 items-center">
				{f.icon}
			</span>
			{named ? (
				<Text
					overflow="truncate"
					// The row is one line high on touch too, where the list of tabs has the whole name.
					className={cn(
						"pointer-coarse:whitespace-nowrap",
						tab.temporary && "italic",
					)}
				>
					{f.name}
				</Text>
			) : null}
			<span className="sr-only">{named ? f.state : words}</span>
			{f.unseen && (
				<span
					aria-hidden
					className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
				/>
			)}
			{on && (
				<Button
					variant="text"
					// The tab closes with Delete; one stop per tab keeps the row short to walk.
					tabIndex={-1}
					aria-label={`Close ${f.name}`}
					onPointerDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						dock.close([tab.id]);
					}}
					size="icon-sm"
					className="text-text-3 hover:bg-surface-3"
					data-testid="panel-tab-close"
				>
					<X aria-hidden className="size-3.5" />
				</Button>
			)}
		</div>
	);
	return (
		<Hint label={words} when={!named}>
			{menu ? menu(tab, el) : el}
		</Hint>
	);
}

function Body({ api }: IDockviewPanelProps) {
	const { dock, body, focus, face } = useParts();
	const el = useRef<HTMLElement>(null);
	const took = useRef<object | null>(null);
	const view = useDock(dock);
	const [visible, setVisible] = useState(api.isVisible);
	useEffect(() => {
		setVisible(api.isVisible);
		const off = api.onDidVisibilityChange((e) => setVisible(e.isVisible));
		return () => off.dispose();
	}, [api]);
	const tab = tabIn(view, api.id);
	useEffect(() => {
		if (!visible || !focus || focus.id !== api.id || took.current === focus)
			return;
		let frame = 0;
		// The library shows a new tab's body a frame or more after it draws; until then it takes no focus.
		const take = (tries: number) => {
			const body = el.current;
			if (!body?.contains(document.activeElement))
				(body?.querySelector<HTMLElement>("[data-takes-focus]") ?? body)?.focus(
					{ preventScroll: true },
				);
			if (body?.contains(document.activeElement)) took.current = focus;
			else if (tries) frame = requestAnimationFrame(() => take(tries - 1));
		};
		take(30);
		return () => cancelAnimationFrame(frame);
	}, [visible, focus, api]);
	if (!tab) return null;
	return (
		// Hidden, its effects stop and its place is kept.
		<Activity mode={visible ? "visible" : "hidden"}>
			<section
				ref={el}
				tabIndex={-1}
				aria-label={face(tab).name}
				className="flex h-full min-h-0 flex-col outline-none"
				data-testid="panel-body"
				data-tab={tab.type}
			>
				{body(tab)}
			</section>
		</Activity>
	);
}

/** Whether this group holds the window's corner, and how wide it is, as the library lays it out. */
function useRow({ containerApi, group }: IDockviewHeaderActionsProps) {
	// The window's corner belongs to one group: the one furthest right in the top row.
	const own = () => {
		const at = group.element.getBoundingClientRect();
		return !containerApi.groups.some((g) => {
			const r = g.element.getBoundingClientRect();
			return (
				g !== group &&
				(r.top < at.top - 1 || r.left > at.left + 1) &&
				r.top <= at.top + 1
			);
		});
	};
	const [mine, setMine] = useState(own);
	const [width, setWidth] = useState(group.api.width);
	const read = useRef(own);
	read.current = own;
	useEffect(() => {
		const look = () => {
			setMine(read.current());
			setWidth(group.api.width);
		};
		look();
		const off = [
			containerApi.onDidLayoutChange(look),
			group.api.onDidDimensionsChange(look),
		];
		return () => {
			for (const d of off) d.dispose();
		};
	}, [containerApi, group]);
	return { mine, width };
}

// A phone's row above the dock has its own `+` and corner.
function Plus(props: IDockviewHeaderActionsProps) {
	const { plus, phone, dock } = useParts();
	const { mine, width } = useRow(props);
	const view = useDock(dock);
	if (phone) return null;
	const tabs = props.panels.flatMap((p) => tabIn(view, p.id) ?? []);
	const folds = foldsTabs(width, tabs.length, mine);
	return (
		<div
			className="flex h-full shrink-0 items-center"
			data-folds={folds || undefined}
		>
			{folds && <Folded tabs={tabs} shown={props.activePanel?.id} />}
			{plus}
		</div>
	);
}

/** A narrow group's tabs in a list, behind how many there are. */
function Folded({
	tabs,
	shown,
}: {
	tabs: DockTab[];
	shown: string | undefined;
}) {
	return (
		<TabList
			tabs={tabs}
			shown={shown}
			trigger={
				<Button
					variant="text"
					aria-label={`${tabs.length} tabs here`}
					className="gap-0.5 px-1.5 text-meta font-normal text-text-3 tabular-nums data-[state=open]:bg-surface-3"
					data-testid="panel-tabs-folded"
				>
					{tabs.length}
					<ChevronDown aria-hidden className="size-3.5" />
				</Button>
			}
		/>
	);
}

function Corner(props: IDockviewHeaderActionsProps) {
	const { corner, phone } = useParts();
	const { mine, width } = useRow(props);
	return mine && !phone ? (
		<div
			className="group/corner flex h-full shrink-0 items-center gap-0.5"
			data-tight={width < TIGHT || undefined}
		>
			{corner}
		</div>
	) : null;
}

/** Tabs by name in a list: press one to show it, or close it there. */
function TabList({
	tabs,
	shown,
	trigger,
}: {
	tabs: readonly DockTab[];
	shown: string | null | undefined;
	trigger: ReactElement;
}) {
	const [open, setOpen] = useState(false);
	return (
		<KitPopover
			family="menu"
			align="start"
			label="Open tabs"
			open={open}
			onOpenChange={setOpen}
			trigger={trigger}
		>
			<ul className="m-0 list-none p-0">
				{tabs.map((t) => (
					<ListedTab
						key={t.id}
						tab={t}
						on={t.id === shown}
						done={() => setOpen(false)}
					/>
				))}
			</ul>
		</KitPopover>
	);
}

/** A phone's row: the shown tab by name with the count, which opens the list of all. */
function PhoneHead() {
	const { dock, face, plus, corner } = useParts();
	const view = useDock(dock);
	const shown = view.tabs.find((t) => t.id === view.active);
	const f = shown && face(shown);
	return (
		<div
			className="flex h-12 shrink-0 items-center gap-1 bg-surface-1 px-2 shadow-[0_1px_0_var(--hairline)]"
			data-testid="panel-phone-head"
		>
			{f ? (
				<TabList
					tabs={view.tabs}
					shown={view.active}
					trigger={
						<Button
							variant="text"
							aria-label={`${f.name}, ${view.tabs.length} open ${view.tabs.length === 1 ? "tab" : "tabs"}`}
							className="h-9 min-w-0 shrink justify-start gap-2 px-2 text-text-1 data-[state=open]:bg-surface-3"
							data-testid="panel-tab-list"
						>
							<span aria-hidden className="flex size-3.5 shrink-0">
								{f.icon}
							</span>
							<span
								className={cn("min-w-0 truncate", shown.temporary && "italic")}
							>
								{f.name}
							</span>
							<span className="shrink-0 text-meta text-text-3 tabular-nums">
								{view.tabs.length}
							</span>
							<ChevronDown
								aria-hidden
								className="size-3.5 shrink-0 text-text-3"
							/>
						</Button>
					}
				/>
			) : null}
			{plus}
			<span className="flex-1" />
			{corner}
		</div>
	);
}

function ListedTab({
	tab,
	on,
	done,
}: {
	tab: DockTab;
	on: boolean;
	done: () => void;
}) {
	const { dock, face, menu } = useParts();
	const f = face(tab);
	const row = (
		// The highlight covers the whole row, its close button included.
		<li
			className={cn(ROW, "gap-0 px-0 hover:bg-surface-3", on && "bg-surface-3")}
		>
			<Button
				variant="text"
				aria-current={on ? "true" : undefined}
				onClick={() => {
					dock.show(tab.id);
					done();
				}}
				className="h-full min-h-0! min-w-0 flex-1 justify-start gap-2 pr-0 pl-2 text-left font-normal text-text-1 after:content-none hover:bg-transparent"
				data-testid="panel-tab-list-row"
			>
				<span aria-hidden className="flex size-3.5 shrink-0">
					{f.icon}
				</span>
				<Text
					overflow="truncate"
					className={tab.temporary ? "italic" : undefined}
				>
					{f.name}
				</Text>
				<span className="sr-only">{f.state}</span>
			</Button>
			<Button
				variant="text"
				aria-label={`Close ${f.name}`}
				onClick={() => dock.close([tab.id])}
				className="h-full min-h-0! w-7 min-w-0! p-0 text-text-3 after:content-none hover:bg-transparent pointer-coarse:w-11"
			>
				<X aria-hidden className="size-3.5" />
			</Button>
		</li>
	);
	return menu ? menu(tab, row) : row;
}

function Nothing() {
	const { corner, plus, empty, phone } = useParts();
	if (phone)
		return (
			<div className="flex h-full min-h-0 flex-col bg-surface-2">{empty}</div>
		);
	return (
		<div className="flex h-full min-h-0 flex-col bg-surface-2">
			<div className="flex h-11 shrink-0 items-center gap-0.5 bg-surface-1 px-1.5 shadow-[0_1px_0_var(--hairline)]">
				{plus}
				<span className="flex-1" />
				{corner}
			</div>
			{empty}
		</div>
	);
}

const components = { body: Body };
const tabComponents = { tab: Tab };
const theme: DockviewTheme = {
	name: "prismalens",
	className: "pl-dock",
	dndTabIndicator: "line",
	tabAnimation: "default",
};

/** The panel's tabs and splits. What a tab is and what `+` offers come from its page. */
export function PanelDock(props: PanelDockProps) {
	const { dock, phone = false } = props;
	useEffect(() => dock.alone(phone), [dock, phone]);
	const drawn = useRef<DockviewApi | null>(null);
	const detach = useRef<(() => void) | null>(null);
	// React may run an effect again on the same library dock, which reports ready only once.
	useEffect(() => {
		if (drawn.current && !detach.current)
			detach.current = dock.attach(drawn.current);
		return () => {
			detach.current?.();
			detach.current = null;
		};
	}, [dock]);
	const root = useRef<HTMLDivElement>(null);
	const pointer = useRef<number | null>(null);
	useEffect(() => {
		const el = root.current;
		if (!el) return;
		const seen = new ResizeObserver(() =>
			dock.resize(el.clientWidth, el.clientHeight),
		);
		seen.observe(el);
		return () => seen.disconnect();
	}, [dock]);
	// The library closes on Delete and Backspace by itself; every close goes through the store.
	const onKeyDownCapture = (e: KeyboardEvent) => {
		const at = e.target as Element;
		if (e.key === "Escape" && pointer.current !== null) {
			// Its pointer drag listens for a cancel, not for the key.
			e.preventDefault();
			e.stopPropagation();
			window.dispatchEvent(
				new PointerEvent("pointercancel", {
					pointerId: pointer.current,
					bubbles: true,
				}),
			);
			pointer.current = null;
			return;
		}
		if (at.getAttribute("role") !== "tab") return;
		const own = at.querySelector("[data-dock-tab]");
		const id = own?.getAttribute("data-dock-tab");
		if (own && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
			// The menu hangs on what this file draws, inside the library's focused tab.
			e.preventDefault();
			e.stopPropagation();
			const box = own.getBoundingClientRect();
			own.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: box.left,
					clientY: box.bottom,
				}),
			);
			return;
		}
		if (!id || (e.key !== "Delete" && e.key !== "Backspace")) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.key === "Backspace") return;
		dock.close([id]);
		// Focus goes to the tab that took its place, never to the page.
		requestAnimationFrame(() => {
			const next = dock.view().active;
			const tab = next
				? root.current?.querySelector(`[data-dock-tab="${next}"]`)
				: null;
			(
				tab?.closest<HTMLElement>('[role="tab"]') ??
				root.current?.querySelector<HTMLElement>("button")
			)?.focus();
		});
	};
	return (
		<Parts value={props}>
			{phone && <PhoneHead />}
			<div
				ref={root}
				className="relative min-h-0 flex-1"
				data-phone={phone || undefined}
				onKeyDownCapture={onKeyDownCapture}
				onPointerDownCapture={(e) => {
					const tab = (e.target as Element).closest('[role="tab"]');
					pointer.current = tab ? e.pointerId : null;
				}}
				onPointerUpCapture={() => {
					pointer.current = null;
				}}
			>
				<DockviewReact
					// The root measures, so the split is fitted with the size it draws at.
					disableAutoResizing
					className="absolute inset-0"
					theme={theme}
					components={components}
					tabComponents={tabComponents}
					leftHeaderActionsComponent={Plus}
					rightHeaderActionsComponent={Corner}
					watermarkComponent={Nothing}
					noPanelsOverlay="watermark"
					defaultRenderer="always"
					disableFloatingGroups
					disableDnd={!dock.movable()}
					dndStrategy="pointer"
					onReady={({ api }) => {
						detach.current?.();
						drawn.current = api;
						detach.current = dock.attach(api);
					}}
				/>
			</div>
		</Parts>
	);
}
