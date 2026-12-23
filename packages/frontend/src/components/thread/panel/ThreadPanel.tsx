// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Maximize2, Minimize2, X } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { keyText } from "@/components/kit/menu-entries";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import type { AppCtx } from "@/components/shell/app.actions";
import { LayoutToggles } from "@/components/shell/LayoutToggles";
import { useRightPanelWidth } from "@/components/shell/PanelShell";
import { Button } from "@/components/ui/button";
import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/hooks/use-toast";
import { useAppCommand } from "@/lib/app-commands";
import { bindingOf } from "@/lib/shortcuts";
import { terminalStore } from "@/lib/terminal/store";
import { openStates } from "./open-state";
import { PanelDock } from "./PanelDock";
import { type OpenRow, PanelEmpty, PanelPlus } from "./PanelOpen";
import type { PaneCtx } from "./pane.actions";
import { type FaceFacts, faceOf } from "./panel-face";
import type { DockTab } from "./panel-layout";
import { type PanelId, paneWide } from "./panel-model";
import { panelTabOf } from "./panel-tabs";
import type { Panel } from "./use-panel";
import type { PaneTool } from "./use-thread-panes";

const FIELD = "input, textarea, select, [contenteditable=true], .xterm";

export interface ThreadPanelProps {
	panel: Panel;
	facts: FaceFacts;
	tools: readonly PaneTool[];
	/** Lines the thread's diff adds and removes. */
	totals: { added: number; removed: number } | null;
	onOpenTool: (id: PaneTool["id"]) => void;
	body: (tab: DockTab) => ReactNode;
	phone: boolean;
	/** A link that opens the thread at a tab. */
	linkOf: (tab: DockTab) => string;
	/** Focus has nowhere of its own to go back to. */
	onLeave: () => void;
}

/** The thread's right panel: its tabs and splits, `+`, the empty page and what the keys do. */
export function ThreadPanel(props: ThreadPanelProps) {
	const { panel, facts, tools, totals, phone } = props;
	const { dock, view, placeOf } = panel;
	const width = useRightPanelWidth();
	const [plus, setPlus] = useState(false);
	const shells = useSyncExternalStore(
		terminalStore.subscribe,
		terminalStore.get,
		terminalStore.get,
	).tabs.filter((t) => t.exitCode === undefined);
	const face = (tab: DockTab) => faceOf(tab, placeOf(tab).search, facts);

	// Each tab opens the panel at its own width: the diff and a split wide, the rest narrow, until the person
	// changes it there. Only a change of tab resizes, so a dragged width is kept.
	const shownType = view.tabs.find((t) => t.id === view.active)?.type;
	const split =
		!!view.active && dock.row(view.active).length < view.tabs.length;
	const widthNow = useRef(width);
	widthNow.current = width;
	useEffect(() => {
		const w = widthNow.current;
		const pane = shownType && panelTabOf(shownType).pane;
		if (pane && pane !== "terminal" && w.can)
			w.setWide(split || paneWide(pane as PanelId));
	}, [shownType, split]);

	const closeMany = (ids: readonly string[]) => {
		const last = ids[0];
		dock.close(ids);
		if (ids.length < 2 || !last) return;
		toast({
			title: `Closed ${ids.length} tabs`,
			action: (
				<ToastAction
					altText="Open them again"
					onClick={() => {
						dock.undo(last);
						panel.reveal();
					}}
				>
					Undo
				</ToastAction>
			),
		});
	};
	const step = (by: 1 | -1) => {
		const { active } = dock.view();
		const row = active ? dock.row(active) : [];
		const at = active ? row.indexOf(active) : -1;
		const next = row[(at + by + row.length) % row.length];
		if (next) dock.show(next);
	};
	useAppCommand(
		"closeTab",
		() => {
			if (view.active) dock.close([view.active]);
		},
		!!view.active,
	);
	useAppCommand("nextTab", () => step(1), view.tabs.length > 1);
	useAppCommand("previousTab", () => step(-1), view.tabs.length > 1);
	useAppCommand("paneAll", () => setPlus(true));

	const states = openStates({ totals, facts, shells: shells.length });
	const rows: OpenRow[] = tools.map(
		({ id, label, icon, action, keys, unavailable }) => ({
			id,
			name: label,
			icon,
			action,
			keys,
			...(states[id] ? { state: states[id] } : {}),
			...(unavailable ? { unavailable } : {}),
			run: () => props.onOpenTool(id),
		}),
	);
	const can = (id: PaneTool["id"]) =>
		tools.some((t) => t.id === id && !t.unavailable);
	const plusCtx: AppCtx = {
		facts: {
			is: {
				paneBrowser: can("browser"),
				terminal: can("terminal"),
				paneChanges: can("changes"),
				paneFiles: can("files"),
				panePulls: can("pull-requests"),
				paneSubagents: can("sub-agents"),
				reopenTab: view.closes.length > 0,
			},
		},
	};

	const paneCtx = (tab: DockTab): PaneCtx => {
		const row = dock.row(tab.id);
		const at = row.indexOf(tab.id);
		return {
			keep: () => dock.keep(tab.id),
			move: (by) => dock.move(tab.id, by),
			split: () => dock.split(tab.id),
			another: () =>
				panel.show(placeOf(tab).search, { from: "plus", another: true }),
			link: props.linkOf(tab),
			close: () => dock.close([tab.id]),
			closeOthers: () => closeMany(row.filter((id) => id !== tab.id)),
			closeRight: () => closeMany(row.slice(at + 1)),
			closeAll: () => closeMany(view.tabs.map((t) => t.id)),
			reopen: () => dock.undo(),
			facts: {
				is: {
					temporary: !!tab.temporary,
					others: row.length > 1,
					first: at === 0,
					last: at === row.length - 1,
					single: tab.type === "browser",
					phone,
					reopens: view.closes.length > 0,
				},
			},
		};
	};

	// Beside the thread, Escape leaves a field, then an expanded panel, then goes back to where the
	// person came from. It closes nothing; a floating panel and a sheet close by their shell.
	const onKeyDown = (e: KeyboardEvent) => {
		if (e.key !== "Escape" || e.defaultPrevented) return;
		if (!width.can || width.floating || width.full) return;
		const at = e.target as HTMLElement;
		if (at.closest(".xterm")) return;
		e.preventDefault();
		e.stopPropagation();
		if (at.matches(FIELD)) {
			at.closest<HTMLElement>('[data-testid="panel-body"]')?.focus({
				preventScroll: true,
			});
			if (document.activeElement !== at) return;
			at.blur();
			return;
		}
		panel.leave() || props.onLeave();
	};

	const expandLabel = width.full ? "Restore the panel" : "Expand the panel";
	const corner = (
		<div className="flex shrink-0 items-center gap-0.5" data-title-row>
			{width.can && (
				<Hint
					label={expandLabel}
					keys={keyText(bindingOf("app.panelExpand")).split("+")}
				>
					<Button
						variant="text"
						size="icon"
						aria-label={expandLabel}
						aria-pressed={width.full}
						onClick={() => width.setFull(!width.full)}
						// Its key still works where a split leaves the button no room.
						className="text-text-3 group-data-tight/corner:hidden"
						data-testid="panel-widen"
					>
						{width.full ? (
							<Minimize2 className="size-3.5" />
						) : (
							<Maximize2 className="size-3.5" />
						)}
					</Button>
				</Hint>
			)}
			{width.can ? (
				<LayoutToggles place="panel" />
			) : (
				<Button
					variant="text"
					size="icon"
					aria-label="Close panel"
					onClick={panel.close}
					className="text-text-3"
					data-testid="thread-panel-close"
				>
					<X className="size-3.5" />
				</Button>
			)}
		</div>
	);
	return (
		// Hears keys pressed anywhere in the panel; each control inside has its own role.
		<div
			role="presentation"
			id="thread-panel"
			onKeyDown={onKeyDown}
			className="flex h-full min-h-0 flex-col"
			data-testid="thread-panel"
		>
			<PanelDock
				dock={dock}
				face={face}
				body={props.body}
				menu={(tab, el: ReactElement) => (
					<Surface id="pane.tab" ctx={paneCtx(tab)}>
						{el}
					</Surface>
				)}
				plus={
					<PanelPlus
						ctx={plusCtx}
						open={plus}
						onOpenChange={setPlus}
						rows={rows}
					/>
				}
				corner={corner}
				empty={<PanelEmpty rows={rows} />}
				phone={phone}
				focus={panel.focus}
			/>
		</div>
	);
}
