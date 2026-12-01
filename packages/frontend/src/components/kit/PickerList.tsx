// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Command } from "cmdk";
import { Check, TriangleAlert } from "lucide-react";
import { type KeyboardEvent, type RefObject, useEffect, useRef } from "react";
import { Hint } from "@/components/shared/Hint";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import {
	composing,
	OptionIcon,
	type PickerOption,
	type PickerRail,
	type PickerRailItem,
} from "./Picker";

/** Past this many rows the picker gets a search field. */
const SEARCH_FROM = 9;

/** Focuses the picker's search, else its list. */
function focusHome(root: HTMLElement | null) {
	(
		root?.querySelector<HTMLElement>("[cmdk-input]") ??
		root?.querySelector<HTMLElement>("[cmdk-list]")
	)?.focus();
}

/** A picker's searchable list: loaded when the picker first opens (#1101 category 12). */
export function PickerList({
	label,
	options,
	groups,
	values,
	actions,
	emptyText,
	searchPlaceholder,
	listTestId,
	pick,
	rail,
}: {
	label: string;
	options: PickerOption[];
	groups: string[];
	values: string[];
	actions?: PickerOption[];
	emptyText: string;
	searchPlaceholder?: string;
	listTestId?: string;
	pick: (o: PickerOption) => void;
	rail?: PickerRail;
}) {
	const root = useRef<HTMLDivElement>(null);
	const railRef = useRef<HTMLDivElement>(null);
	const searchable = !!rail || options.length >= SEARCH_FROM;
	const toList = () => focusHome(root.current);
	// The list opens on its search, else on its list: the popover would focus a row's star (#1154).
	useEffect(() => {
		const el = root.current;
		if (el && !el.contains(document.activeElement)) focusHome(el);
	}, []);
	const list = (
		<Command
			// Each tile is its own list: its first row is highlighted and the search starts empty.
			key={rail?.value}
			ref={root}
			tabIndex={-1}
			loop
			label={label}
			className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
			data-testid={listTestId}
			onKeyDown={(e) => {
				// Tab leaves the picker, so Right at the caret's end reaches the highlighted row's control.
				if (e.key !== "ArrowRight" || composing(e)) return;
				if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
				const at = e.target;
				if (at instanceof HTMLInputElement) {
					if (at.selectionStart !== at.value.length) return;
				}
				const control = root.current?.querySelector<HTMLElement>(
					'[cmdk-item][data-selected="true"] [data-row-control] button',
				);
				if (!control) return;
				e.preventDefault();
				control.focus();
			}}
			filter={(_, search, keywords) =>
				keywords?.some((k) => k.toLowerCase().includes(search.toLowerCase()))
					? 1
					: 0
			}
		>
			{searchable && (
				<>
					<Command.Input
						onKeyDown={(e) => {
							// Left at the start of the search goes back to the rail, as Right came from it.
							const at = e.currentTarget.selectionStart === 0;
							if (rail && e.key === "ArrowLeft" && at && !composing(e)) {
								e.preventDefault();
								railRef.current
									?.querySelector<HTMLElement>('[aria-selected="true"]')
									?.focus();
							}
						}}
						placeholder={searchPlaceholder ?? `Search ${label.toLowerCase()}`}
						className="h-8 w-full bg-transparent px-2 text-body text-text-1 outline-none placeholder:text-text-3"
						data-testid="picker-search"
					/>
					<div className="-mx-1 my-1 h-px bg-hairline" />
				</>
			)}
			<Command.List
				tabIndex={-1}
				onKeyDown={(e) => {
					if (!(e.target as Element).closest("[data-row-control]")) return;
					// cmdk would take Enter for its highlighted row; here it is the control's (#1154).
					if (e.key === "Enter") e.stopPropagation();
					if (e.key === "ArrowLeft") e.preventDefault();
					// Up and Down bubble on, so cmdk moves the highlight.
					if (["ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)) toList();
				}}
				// A short list shows whole and the popover scrolls at the room it has; only a searchable one caps itself.
				className={cn(
					"outline-none",
					rail
						? "min-h-0 flex-1 overflow-y-auto"
						: searchable && "max-h-[320px] overflow-y-auto",
				)}
			>
				<Command.Empty className="px-2 py-1.5 text-body text-text-3">
					{emptyText}
				</Command.Empty>
				{groups.map((g) => (
					<Command.Group
						key={g || "all"}
						heading={g || undefined}
						className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3"
					>
						{options
							.filter((o) => (o.group ?? "") === g)
							.map((o) => (
								<Row
									key={`${g}:${o.id}`}
									option={o}
									on={!o.run && values.includes(o.id)}
									onPick={() => pick(o)}
								/>
							))}
					</Command.Group>
				))}
				{actions?.length ? (
					<Command.Group forceMount>
						<div className="-mx-1 my-1 h-px bg-hairline" />
						{actions.map((o) => (
							<Row
								key={`action:${o.id}`}
								option={o}
								on={false}
								onPick={() => pick(o)}
								always
							/>
						))}
					</Command.Group>
				) : null}
			</Command.List>
		</Command>
	);
	if (!rail) return list;
	return (
		// Both panes fit the room the popover has, so the rail's foot (Add agent) stays in view.
		<div className="flex h-[min(400px,calc(var(--radix-popper-available-height,400px)-8px))]">
			<Rail rail={rail} railRef={railRef} toSearch={toList} />
			{list}
		</div>
	);
}

/**
 * Up and Down walk every tile, showing a tile's rows as they reach it; Right goes to the search.
 * An action tile (Add agent) runs only on Enter or a click.
 */
function Rail({
	rail,
	railRef,
	toSearch,
}: {
	rail: PickerRail;
	railRef: RefObject<HTMLDivElement | null>;
	toSearch: () => void;
}) {
	const shows = rail.items.filter((t) => !t.run);
	const actions = rail.items.filter((t) => t.run);
	// The buttons' DOM order is `[...shows, ...actions]`, the order they draw in.
	const move = (from: HTMLButtonElement, by: number) => {
		const pane = railRef.current?.parentElement;
		const buttons = [...(pane?.querySelectorAll("button") ?? [])];
		const i = (buttons.indexOf(from) + by + buttons.length) % buttons.length;
		buttons[i]?.focus();
		const next = shows[i];
		if (next) rail.onChange(next.id);
	};
	const arrows = (e: KeyboardEvent<HTMLButtonElement>) => {
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			move(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
		} else if (e.key === "ArrowRight") {
			e.preventDefault();
			toSearch();
		}
	};
	// The tablist scrolls, so an outline outside a tile would be clipped: draw it inside.
	const look =
		"relative flex size-9 shrink-0 items-center justify-center rounded-control focus-visible:-outline-offset-2 text-text-2 hover:bg-surface-3 hover:text-text-1 data-[on]:bg-surface-3 data-[on]:text-text-1";
	const face = (t: PickerRailItem, on: boolean) => (
		<>
			{t.mark ??
				(t.icon && (
					<t.icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
				))}
			{on && (
				<span
					aria-hidden
					className="absolute top-2 bottom-2 -left-1 w-0.5 rounded-full bg-accent"
				/>
			)}
		</>
	);
	const tab = (t: PickerRailItem, on: boolean) => (
		<Hint key={t.id} label={t.name} side="left">
			<button
				type="button"
				role="tab"
				aria-selected={on}
				aria-label={t.name}
				tabIndex={on ? 0 : -1}
				onClick={() => rail.onChange(t.id)}
				onKeyDown={arrows}
				data-on={on || undefined}
				data-testid={t.testId ?? `rail-${t.id}`}
				className={look}
			>
				{face(t, on)}
			</button>
		</Hint>
	);
	const action = (t: PickerRailItem) => (
		<Hint key={t.id} label={t.name} side="left">
			<button
				type="button"
				aria-label={t.name}
				onClick={() => t.run?.()}
				onKeyDown={arrows}
				data-testid={t.testId ?? `rail-${t.id}`}
				className={look}
			>
				{face(t, false)}
			</button>
		</Hint>
	);
	return (
		<div className="relative mr-1 flex shrink-0 flex-col items-center gap-1 py-0.5 pr-1 after:absolute after:inset-y-0 after:right-0 after:w-px after:bg-hairline">
			<div
				ref={railRef}
				role="tablist"
				aria-orientation="vertical"
				aria-label={rail.label}
				className="flex min-h-0 flex-col items-center gap-1 overflow-y-auto rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent max-md:gap-3 pointer-coarse:gap-3"
				data-testid="picker-rail"
			>
				{shows.map((t) => tab(t, t.id === rail.value))}
			</div>
			<div className="mt-auto flex shrink-0 flex-col items-center">
				{actions.map((t) => action(t))}
			</div>
		</div>
	);
}

function Row({
	option,
	on,
	onPick,
	always,
}: {
	option: PickerOption;
	on: boolean;
	onPick: () => void;
	/** Shown whatever the search says (an action row). */
	always?: boolean;
}) {
	const roomy = useMediaQuery("(min-width: 640px)");
	// cmdk's item sets its own pointer handlers, so the hint hangs on a span that fills the row.
	const body = (
		<span className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2">
			<OptionIcon option={option} />
			<span className="min-w-0 flex-1 truncate">{option.name}</span>
			{option.warn && (
				<TriangleAlert
					aria-label={option.description ?? "Caution"}
					className="size-3.5 shrink-0 text-warn!"
				/>
			)}
			{on && <Check aria-label="Current" className="size-3.5 shrink-0" />}
		</span>
	);
	return (
		<Command.Item
			value={`${option.group ?? ""}\u0000${option.id}`}
			keywords={[option.name, option.group ?? "", ...(option.keywords ?? [])]}
			forceMount={always}
			onSelect={onPick}
			data-on={on || undefined}
			data-testid={option.testId ?? `picker-option-${option.id}`}
			className="flex h-8 cursor-default items-stretch gap-1 rounded-control pr-2 text-body text-text-1 select-none data-[selected=true]:bg-surface-3 [&_svg]:text-text-2"
		>
			{option.description ? (
				<Hint label={option.description} side={roomy ? "right" : "top"}>
					{body}
				</Hint>
			) : (
				body
			)}
			{option.trailing && (
				<span data-row-control className="flex shrink-0 items-center">
					{option.trailing}
				</span>
			)}
		</Command.Item>
	);
}
