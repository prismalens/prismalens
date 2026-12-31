// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { List, Root as TileRoot, Trigger } from "@radix-ui/react-tabs";
import { Fragment, type ReactElement, type ReactNode, useRef } from "react";
import {
	Tabs as Root,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export interface TabItem {
	value: string;
	label: string;
	/** A count after the label, in the meta colour. */
	count?: number;
	testId?: string;
}

/** The id of `value`'s tab in a row that names its `panelId`. */
export const tabId = (panelId: string, value: string) =>
	`${panelId}-tab-${value}`;

/**
 * The one tabs style (pattern sheet §0.2): plain words with the sliding
 * underline. PR view, palette and settings all use it; no pills, no boxes.
 */
export function Tabs({
	items,
	value,
	onValueChange,
	label,
	trailing,
	fill,
	children,
	panelId,
	wrap,
}: {
	items: TabItem[];
	value: string;
	onValueChange: (value: string) => void;
	label: string;
	/** Controls on the tab row's right, e.g. a pane menu and Close. */
	trailing?: ReactNode;
	/** The tabs and their panel fill a column, as a side panel's do. */
	fill?: boolean;
	/** `TabPanel`s, one per item. */
	children?: ReactNode;
	/** The one region that shows whichever tab is picked, kept outside this row so it never remounts. */
	panelId?: string;
	/** Puts each tab inside its object's registered surface, for its context menu. */
	wrap?: (item: TabItem, tab: ReactElement) => ReactElement;
}) {
	const list = (
		// A tab row scrolls sideways on purpose when its words outgrow a phone.
		<TabsList
			aria-label={label}
			data-behaviour="tabs"
			className="max-w-full overflow-x-auto px-1"
			data-scroll-x
		>
			{items.map((t) => {
				const tab = (
					<TabsTrigger
						key={t.value}
						value={t.value}
						data-testid={t.testId}
						// Only a panel on the page is named; the palette's filter has none.
						{...(children
							? {}
							: {
									"aria-controls":
										panelId && t.value === value ? panelId : undefined,
								})}
						{...(panelId ? { id: tabId(panelId, t.value) } : {})}
						className="group/tab min-w-6 shrink-0 whitespace-nowrap focus-visible:outline-none"
					>
						{/* Active is the word plus the underline; key focus outlines the label only (ui/tabs marks pointer presses). */}
						<span className="inline-flex items-center gap-1.5 rounded-control outline-accent group-focus-visible/tab:outline group-focus-visible/tab:outline-offset-2 group-data-[pointer]/tab:outline-none!">
							{t.label}
							{t.count !== undefined && (
								<span className="text-meta text-text-3 tabular-nums">
									{t.count}
								</span>
							)}
						</span>
					</TabsTrigger>
				);
				return wrap ? <Fragment key={t.value}>{wrap(t, tab)}</Fragment> : tab;
			})}
		</TabsList>
	);
	return (
		<Root
			value={value}
			onValueChange={onValueChange}
			className={fill ? "flex min-h-0 min-w-0 flex-1 flex-col" : "min-w-0"}
		>
			{trailing ? (
				<div className="flex min-w-0 items-center gap-1">
					<div className="min-w-0 flex-1">{list}</div>
					{trailing}
				</div>
			) : (
				list
			)}
			{children}
		</Root>
	);
}

export function TabPanel({
	value,
	fill,
	children,
}: {
	value: string;
	/** Fills the rest of a `fill` column, with no gap above. */
	fill?: boolean;
	children: ReactNode;
}) {
	return (
		<TabsContent
			value={value}
			className={
				fill
					? "mt-0 flex min-h-0 flex-1 flex-col outline-none"
					: "mt-3 outline-none"
			}
		>
			{children}
		</TabsContent>
	);
}

export interface TileTab {
	value: string;
	label: string;
	icon: ReactNode;
	testId?: string;
}

/** A few ways to do one thing, as tiles with a picture each: one tab stop, arrows move and pick. */
export function TileTabs({
	items,
	value,
	onPick,
	label,
	disabled,
	className,
	testId,
}: {
	items: TileTab[];
	value: string;
	/** `byKey`: an arrow picked it, so focus stays on the tiles. */
	onPick: (value: string, byKey: boolean) => void;
	label: string;
	disabled?: boolean;
	/** Its columns. */
	className?: string;
	testId?: string;
}) {
	const byKey = useRef(false);
	return (
		<TileRoot value={value} onValueChange={(v) => onPick(v, byKey.current)}>
			<List
				aria-label={label}
				data-behaviour="tabs"
				className={cn("grid gap-1", className)}
				onKeyDownCapture={() => {
					byKey.current = true;
				}}
				onPointerDownCapture={() => {
					byKey.current = false;
				}}
				// A press picks on its way down; the field that opens then keeps the focus it took.
				onMouseDown={(e) => e.preventDefault()}
				data-testid={testId}
			>
				{items.map((t) => (
					<Trigger
						key={t.value}
						value={t.value}
						disabled={disabled}
						// The caller draws what a tile shows, so there is no panel to point at.
						aria-controls={undefined}
						className="flex min-w-0 flex-col items-center justify-center gap-1.5 rounded-pool px-1 py-2.5 text-meta text-text-2 outline-none focus-visible:ring-2 focus-visible:ring-accent enabled:hover:bg-row-hover disabled:opacity-50 data-[state=active]:bg-surface-4 data-[state=active]:text-text-1 enabled:data-[state=active]:hover:bg-surface-4"
						data-testid={t.testId}
					>
						{t.icon}
						<span className="max-w-full truncate">{t.label}</span>
					</Trigger>
				))}
			</List>
		</TileRoot>
	);
}
