// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Plus } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import type { ActionId } from "@/components/kit/actions";
import type { RowDress } from "@/components/kit/menu-entries";
import { Surface, SurfaceList, SurfaceMore } from "@/components/kit/Surface";
import type { AppCtx } from "@/components/shell/app.actions";
import { useAppCommand } from "@/lib/app-commands";
import { confirmed } from "@/lib/feedback";
import { terminalStore } from "@/lib/terminal/store";
import { cn } from "@/lib/utils";
import { type OpenFacts, type OpenState, openStates } from "./open-state";
import type { PaneTool } from "./use-thread-panes";

/** One type the panel can open. */
export interface OpenRow {
	id: string;
	/** The registered action that opens it, which is its row in the + menu. */
	action: ActionId;
	name: string;
	state?: OpenState;
	/** Why it cannot open here, what to do, and the why in three words. */
	unavailable?: { why: string; next: string; short: string };
	run: () => void;
}

/** The empty panel: the rows of the + menu, in the middle at the menu's own size. */
export function PanelEmpty({
	ctx,
	rows,
}: {
	ctx: AppCtx;
	rows: readonly OpenRow[];
}) {
	return (
		<div
			className="flex min-h-0 flex-1 overflow-y-auto p-4"
			data-testid="panel-empty"
		>
			<div className="m-auto w-60 max-w-full">
				<SurfaceList
					id="pane.open"
					ctx={ctx}
					dress={dressAll(rows)}
					testId="panel-open"
				/>
			</div>
		</div>
	);
}

const dressOf = ({ name, state, unavailable, run }: OpenRow): RowDress => ({
	label: name,
	run,
	why: unavailable?.short,
	blocked:
		unavailable &&
		(() => confirmed({ what: unavailable.why, detail: unavailable.next })),
	note: state && (
		<>
			<span
				aria-hidden
				className={cn("flex items-center gap-1.5", state.tone ?? "text-text-2")}
			>
				{state.mark}
				<span>{state.count}</span>
			</span>
			<span className="sr-only">{state.said}</span>
		</>
	),
});

const dressAll = (rows: readonly OpenRow[]) =>
	Object.fromEntries(rows.map((r) => [r.action, dressOf(r)]));

/** The `+` after the tabs: the same types as a menu. */
export function PanelPlus({
	ctx,
	rows,
	open,
	onOpenChange,
}: {
	ctx: AppCtx;
	rows: readonly OpenRow[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Surface id="pane.open" ctx={ctx}>
			<span className="flex shrink-0" tabIndex={-1}>
				<SurfaceMore
					id="pane.open"
					ctx={ctx}
					align="start"
					open={open}
					onOpenChange={onOpenChange}
					dress={dressAll(rows)}
					trigger={
						<button
							type="button"
							aria-label="Open a tab"
							className="grid size-7 shrink-0 place-items-center rounded-control text-text-3 transition-colors duration-(--dur-instant) hover:bg-surface-3 hover:text-text-1 data-[state=open]:bg-surface-3 pointer-coarse:size-11"
							data-testid="panel-plus"
						>
							<Plus aria-hidden className="size-3.5" />
						</button>
					}
				/>
			</span>
		</Surface>
	);
}

export interface PanelOpenProps {
	tools: readonly PaneTool[];
	facts: OpenFacts;
	/** Lines the thread's diff adds and removes. */
	totals: { added: number; removed: number } | null;
	onOpen: (id: PaneTool["id"]) => void;
}

function useOpenRows({ tools, facts, totals, onOpen }: PanelOpenProps) {
	const shells = useSyncExternalStore(
		terminalStore.subscribe,
		terminalStore.get,
		terminalStore.get,
	).tabs.filter((t) => t.exitCode === undefined).length;
	const states = openStates({ totals, facts, shells });
	const can = (id: PaneTool["id"]) =>
		tools.some((t) => t.id === id && !t.unavailable);
	const rows: OpenRow[] = tools.map(({ id, label, action, unavailable }) => {
		const state = id === "new" ? undefined : states[id];
		return {
			id,
			name: label,
			action,
			...(state ? { state } : {}),
			...(unavailable ? { unavailable } : {}),
			run: () => onOpen(id),
		};
	});
	const ctx: AppCtx = {
		facts: {
			is: {
				paneBrowser: can("browser"),
				terminal: can("terminal"),
				paneChanges: can("changes"),
				paneFiles: can("files"),
				panePulls: can("pull-requests"),
				paneSubagents: can("sub-agents"),
			},
		},
	};
	return { ctx, rows };
}

/** The `+` of a thread's panel, which the palette can open too. */
export function ThreadPlus({
	open: held = false,
	...props
}: PanelOpenProps & {
	/** Open from the start, for the gallery. */
	open?: boolean;
}) {
	const [open, setOpen] = useState(held);
	useAppCommand("paneAll", () => setOpen(true));
	return (
		<PanelPlus {...useOpenRows(props)} open={open} onOpenChange={setOpen} />
	);
}

/** A thread's panel with nothing open in it. */
export const ThreadEmpty = (props: PanelOpenProps) => (
	<PanelEmpty {...useOpenRows(props)} />
);
