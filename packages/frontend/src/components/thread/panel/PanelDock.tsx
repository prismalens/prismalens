// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	DockviewReact,
	type DockviewTheme,
	type IDockviewHeaderActionsProps,
	type IDockviewPanelHeaderProps,
	type IDockviewPanelProps,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";
import "./dock.css";
import { X } from "lucide-react";
import {
	Activity,
	createContext,
	type KeyboardEvent,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { Hint } from "@/components/shared/Hint";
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
	menu?: (tab: DockTab, el: ReactNode) => ReactNode;
	/** The `+` after a group's tabs. */
	plus: ReactNode;
	/** Expand and the panel toggles, at the end of the first row. */
	corner: ReactNode;
	/** What an open panel with no tabs shows. */
	empty: ReactNode;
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

function Tab({ api }: IDockviewPanelHeaderProps) {
	const { dock, face, menu } = useParts();
	const view = useDock(dock);
	const [wide, setWide] = useState(api.group.api.width >= NAMES_FROM);
	const [on, setOn] = useState(api.isActive);
	useEffect(() => {
		const read = () => {
			setWide(api.group.api.width >= NAMES_FROM);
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
		// biome-ignore lint/a11y/noStaticElementInteractions: the library's own element round it is the tab; this only adds the pointer's faster ways.
		<div
			data-dock-tab={tab.id}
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
				"group/tab relative flex h-[30px] items-center gap-[7px] rounded-control text-body",
				on
					? "max-w-[200px] bg-surface-2 pr-1 pl-2 text-text-1 shadow-[0_0_0_1px_var(--hairline),0_1px_2px_rgb(0_0_0/0.12)]"
					: "text-text-3 hover:text-text-1",
				!on && (named ? "max-w-[160px] px-2" : "w-9 justify-center"),
			)}
		>
			<span aria-hidden className="flex size-3.5 shrink-0 items-center">
				{f.icon}
			</span>
			{named ? (
				<span className={cn("min-w-0 truncate", tab.temporary && "italic")}>
					{f.name}
				</span>
			) : null}
			<span className="sr-only">{named ? f.state : words}</span>
			{f.unseen && (
				<span
					aria-hidden
					className="absolute top-1 right-1 size-1.5 rounded-full bg-accent"
				/>
			)}
			{on && (
				<button
					type="button"
					// The tab closes with Delete; one stop per tab keeps the row short to walk.
					tabIndex={-1}
					aria-label={`Close ${f.name}`}
					onPointerDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						e.stopPropagation();
						dock.close([tab.id]);
					}}
					className="grid size-6 shrink-0 place-items-center rounded-control text-text-3 hover:bg-surface-3 hover:text-text-1"
					data-testid="panel-tab-close"
				>
					<X aria-hidden className="size-3.5" />
				</button>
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
	const { dock, body } = useParts();
	const view = useDock(dock);
	const [visible, setVisible] = useState(api.isVisible);
	useEffect(() => {
		setVisible(api.isVisible);
		const off = api.onDidVisibilityChange((e) => setVisible(e.isVisible));
		return () => off.dispose();
	}, [api]);
	const tab = tabIn(view, api.id);
	if (!tab) return null;
	return (
		// Hidden, its effects stop and its place is kept.
		<Activity mode={visible ? "visible" : "hidden"}>
			<div
				className="flex h-full min-h-0 flex-col"
				data-testid="panel-body"
				data-tab={tab.type}
			>
				{body(tab)}
			</div>
		</Activity>
	);
}

const Plus = () => (
	<div className="flex h-full items-center">{useParts().plus}</div>
);

function Corner({ containerApi, group }: IDockviewHeaderActionsProps) {
	const { corner } = useParts();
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
	const read = useRef(own);
	read.current = own;
	useEffect(() => {
		setMine(read.current());
		const off = containerApi.onDidLayoutChange(() => setMine(read.current()));
		return () => off.dispose();
	}, [containerApi]);
	return mine ? (
		<div className="flex h-full items-center gap-0.5">{corner}</div>
	) : null;
}

function Nothing() {
	const { corner, plus, empty } = useParts();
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
	const { dock } = props;
	const detach = useRef<(() => void) | null>(null);
	useEffect(() => () => detach.current?.(), []);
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
		const id = at
			.querySelector("[data-dock-tab]")
			?.getAttribute("data-dock-tab");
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
			<div
				ref={root}
				className="relative min-h-0 flex-1"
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
					dndStrategy="pointer"
					onReady={({ api }) => {
						detach.current?.();
						detach.current = dock.attach(api);
					}}
				/>
			</div>
		</Parts>
	);
}
