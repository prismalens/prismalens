// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type LucideIcon, Plus } from "lucide-react";
import { Menu } from "@/components/kit/Menu";
import { isMac, keyText } from "@/components/kit/menu-entries";
import { Surface } from "@/components/kit/Surface";
import { Hint } from "@/components/shared/Hint";
import type { AppCtx } from "@/components/shell/app.actions";
import { toast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { OpenState } from "./open-state";

/** One type the panel can open. */
export interface OpenRow {
	id: string;
	name: string;
	icon: LucideIcon;
	/** The binding that opens it; empty when none does. */
	keys: string;
	state?: OpenState;
	/** Why it cannot open here, what to do, and the why in three words. */
	unavailable?: { why: string; next: string; short: string };
	run: () => void;
}

/** The empty panel: every type it can open as a card, in the middle. */
export function PanelEmpty({ rows }: { rows: readonly OpenRow[] }) {
	return (
		<div
			className="@container flex min-h-0 flex-1 overflow-y-auto p-4"
			data-testid="panel-empty"
		>
			<fieldset
				aria-label="Open a tab"
				className="m-auto grid w-full min-w-0 max-w-[25rem] grid-cols-2 gap-2.5 border-0 p-0 @xl:max-w-[36rem] @xl:grid-cols-3"
			>
				{rows.map((r) => (
					<OpenCard key={r.id} row={r} />
				))}
			</fieldset>
		</div>
	);
}

function OpenCard({ row }: { row: OpenRow }) {
	const { unavailable: off, state } = row;
	return (
		<Hint label={off?.why ?? ""} meta={off?.next} when={!!off}>
			<button
				type="button"
				// Not `disabled`: it stays a stop, so its reason is reached by key and by touch.
				aria-disabled={off ? true : undefined}
				aria-label={[row.name, off ? `${off.why} ${off.next}` : state?.said]
					.filter(Boolean)
					.join(", ")}
				aria-keyshortcuts={
					!off && row.keys
						? row.keys.replaceAll("Mod", isMac() ? "Meta" : "Control")
						: undefined
				}
				onClick={() =>
					off ? toast({ title: off.why, description: off.next }) : row.run()
				}
				className={cn(
					"flex h-24 min-w-0 flex-col justify-between rounded-pool p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent",
					off
						? "cursor-default shadow-[0_0_0_1px_var(--hairline)]"
						: "bg-surface-3 shadow-[0_0_0_1px_var(--hairline),0_1px_2px_rgb(0_0_0/0.08)] transition-colors duration-(--dur-instant) hover:bg-surface-4",
				)}
				data-testid={`panel-open-${row.id}`}
			>
				<span className="flex w-full min-w-0 items-center justify-between gap-2">
					<span
						className={cn(
							"grid size-8 shrink-0 place-items-center rounded-control",
							off ? "text-text-3" : "bg-surface-2 text-text-1",
						)}
					>
						<row.icon aria-hidden className="size-4 stroke-[1.75]" />
					</span>
					{!off && state && (
						<span
							className={cn(
								"flex min-w-0 items-center gap-1.5 text-meta tabular-nums",
								state.tone ?? "text-text-2",
							)}
							data-testid={`panel-open-${row.id}-state`}
						>
							{state.mark && (
								<span className="flex size-3.5 shrink-0 items-center justify-center">
									{state.mark}
								</span>
							)}
							<span className="truncate">
								{state.count}
								{state.word && ` ${state.word}`}
							</span>
						</span>
					)}
				</span>
				<span className="flex w-full min-w-0 items-center justify-between gap-2">
					<span
						className={cn(
							"truncate text-body font-medium",
							off ? "text-text-3" : "text-text-1",
						)}
					>
						{row.name}
					</span>
					{!off && row.keys && (
						<kbd className="shrink-0 font-sans text-meta text-text-3 touch-only:hidden">
							{keyText(row.keys)}
						</kbd>
					)}
				</span>
			</button>
		</Hint>
	);
}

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
				<Menu
					label="Open a tab"
					align="start"
					open={open}
					onOpenChange={onOpenChange}
					entries={rows.map(({ state, unavailable, ...r }) => ({
						id: r.id,
						label: r.name,
						icon: r.icon,
						keys: r.keys,
						onSelect: r.run,
						...(unavailable ? { disabled: true, why: unavailable.short } : {}),
						...(state
							? {
									note: (
										<span
											className={cn(
												"flex items-center gap-1.5",
												state.tone ?? "text-text-2",
											)}
										>
											{state.mark}
											<span aria-hidden>{state.count}</span>
											<span className="sr-only">{state.said}</span>
										</span>
									),
								}
							: {}),
					}))}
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
