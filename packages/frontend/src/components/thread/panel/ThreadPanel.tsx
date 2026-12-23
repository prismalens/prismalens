// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { RunWorkspace } from "@prismalens/contracts";
import { Maximize2, Minimize2, SquareTerminal, X } from "lucide-react";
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
import { SUBAGENT_WORD } from "@/lib/subagents";
import { terminalStore } from "@/lib/terminal/store";
import { SubagentMark } from "../SubagentNode";
import { PanelDock } from "./PanelDock";
import {
	type OpenRow,
	type OpenRows,
	PanelOpen,
	PanelPlus,
} from "./PanelOpenList";
import { prSummary } from "./PullRequests";
import type { PaneCtx } from "./pane.actions";
import { type FaceFacts, faceOf, PrIcon } from "./panel-face";
import type { DockTab } from "./panel-layout";
import { type PanelId, paneWide } from "./panel-model";
import { panelTabOf } from "./panel-tabs";
import type { Panel } from "./use-panel";
import type { PaneTool } from "./use-thread-panes";

const FIELD = "input, textarea, select, [contenteditable=true], .xterm";
/** The rows a menu shows before its own list says the rest. */
const THINGS = 5;
const BUSY_FIRST = { failed: 0, running: 1, cancelled: 2, completed: 3 };
const PR_FIRST: Record<string, number> = {
	failing: 0,
	attention: 1,
	ready: 2,
	open: 3,
	draft: 4,
};

export interface ThreadPanelProps {
	threadId: string;
	panel: Panel;
	facts: FaceFacts;
	workspace: RunWorkspace | null | undefined;
	tools: readonly PaneTool[];
	/** Lines the thread's diff adds and removes, for its row. */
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
	const { threadId, panel, facts, workspace, tools, totals, phone } = props;
	const { dock, view, placeOf } = panel;
	const width = useRightPanelWidth();
	const [plus, setPlus] = useState(false);
	const shells = useSyncExternalStore(
		terminalStore.subscribe,
		terminalStore.get,
		terminalStore.get,
	).tabs.filter((t) => t.exitCode === undefined);
	const face = (tab: DockTab) => faceOf(tab, placeOf(tab).search, facts);

	// Each tab opens the panel at its own width: the diff wide, the rest narrow, until the person
	// changes it there. Only a change of tab resizes, so a dragged width is kept.
	const shownType = view.tabs.find((t) => t.id === view.active)?.type;
	const widthNow = useRef(width);
	widthNow.current = width;
	useEffect(() => {
		const w = widthNow.current;
		const pane = shownType && panelTabOf(shownType).pane;
		if (pane && pane !== "terminal" && w.can)
			w.setWide(paneWide(pane as PanelId));
	}, [shownType]);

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

	const things: OpenRow[] = [
		...facts.prs
			.filter((p) => p.tone !== "merged" && p.tone !== "closed")
			.sort((a, b) => (PR_FIRST[a.tone] ?? 9) - (PR_FIRST[b.tone] ?? 9))
			.map((pr) => ({
				id: `pull-request:${pr.id}`,
				name: `#${pr.number} ${pr.title ?? pr.repo}`,
				icon: <PrIcon pr={pr} />,
				note: prSummary(pr),
				run: () =>
					panel.show(
						{ panel: "thread", section: `pull-requests:${pr.id}` },
						{ from: "plus" },
					),
			})),
		...[...facts.subagents]
			.sort((a, b) => BUSY_FIRST[a.state] - BUSY_FIRST[b.state])
			.map((s) => ({
				id: `sub-agent:${s.sessionId}`,
				name: s.title,
				icon: <SubagentMark state={s.state} />,
				note: SUBAGENT_WORD[s.state],
				run: () =>
					panel.show(
						{ panel: "thread", section: `sub-agent:${s.sessionId}` },
						{ from: "plus" },
					),
			})),
	].slice(0, THINGS);
	const rowsFor = (done: () => void): OpenRows => {
		const then = (run: () => void) => () => {
			done();
			run();
		};
		return {
			types: tools.map((t) => ({
				id: t.id,
				name: t.label,
				icon: <t.icon className="size-3.5" />,
				detail: t.detail,
				keys: t.keys,
				...(t.id === "changes" && totals && !t.unavailable
					? {
							note: (
								<>
									<span className="text-ok">+{totals.added}</span>{" "}
									<span className="text-danger">−{totals.removed}</span>
								</>
							),
						}
					: {}),
				...(t.unavailable ? { unavailable: t.unavailable } : {}),
				run: then(() => props.onOpenTool(t.id)),
			})),
			things: things.map((r) => ({ ...r, run: then(r.run) })),
			running: phone
				? []
				: shells.map((t) => ({
						id: `shell:${t.id}`,
						name: t.title,
						icon: <SquareTerminal className="size-3.5" />,
						run: then(() => {
							terminalStore.activate(t.id);
							terminalStore.requestOpen();
						}),
					})),
			closed: view.closes
				.flat()
				.slice(0, 3)
				.map(({ tab }) => {
					const f = face(tab);
					return {
						id: `closed:${tab.id}`,
						name: f.name,
						icon: f.icon,
						run: then(() => dock.undo(tab.id)),
					};
				}),
		};
	};
	const onFile = (path: string, line?: number) =>
		panel.show(
			{ panel: "files", path, ...(line ? { line } : {}) },
			{ from: "plus" },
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
				paneDetails: can("details"),
				paneKind: can("kind"),
				reopenTab: view.closes.length > 0,
			},
		},
	};
	const shut = () => setPlus(false);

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
						className="text-text-3"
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
						list={
							<PanelOpen
								runId={threadId}
								workspace={workspace}
								rows={rowsFor(shut)}
								onFile={(path, line) => {
									shut();
									onFile(path, line);
								}}
							/>
						}
					/>
				}
				corner={corner}
				empty={
					<PanelOpen
						page
						runId={threadId}
						workspace={workspace}
						rows={rowsFor(() => {})}
						onFile={onFile}
					/>
				}
				phone={phone}
				focus={panel.focus}
			/>
		</div>
	);
}
