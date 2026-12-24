// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Plus } from "lucide-react";
import type { ActionId } from "@/components/kit/actions";
import type { RowDress } from "@/components/kit/menu-entries";
import { Surface, SurfaceList, SurfaceMore } from "@/components/kit/Surface";
import type { AppCtx } from "@/components/shell/app.actions";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { OpenState } from "./open-state";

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
		(() => toast({ title: unavailable.why, description: unavailable.next })),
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
