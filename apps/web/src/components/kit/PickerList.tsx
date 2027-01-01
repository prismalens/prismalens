// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createListboxController,
	Listbox,
	ListboxGroup,
	ListboxGroupLabel,
	ListboxItem,
} from "@ui-sdk/react/listbox";
import { Check, TriangleAlert } from "lucide-react";
import {
	cloneElement,
	isValidElement,
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type ReactElement,
	type ReactNode,
	type RefObject,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { caretAt, composing, plainKey } from "@/components/kit/edges";
import {
	OptionIcon,
	type PickerOption,
	type PickerRail,
	type PickerRailItem,
} from "@/components/kit/Picker";
import { ROW_HEIGHT, ROW_SEARCH } from "@/components/kit/row";
import { TileRail } from "@/components/kit/TileRail";
import { Hint } from "@/components/shared/Hint";
import { MARK_SIZE } from "@/components/shared/mark-size";
import { CommandParts, revealRow, rowForKey } from "@/components/ui/command";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

/** Past this many rows the picker gets a search field. */
const SEARCH_FROM = 9;

/** Focuses the picker's search, else its list. */
function focusHome(root: HTMLElement | null) {
	(
		root?.querySelector<HTMLElement>("[cmdk-input]") ??
		root?.querySelector<HTMLElement>("[cmdk-list]")
	)?.focus();
}

/** The SDK makes element ids of a value, and a group's name may hold a NUL, which no id can. */
const rowValue = (o: PickerOption) =>
	`${encodeURIComponent(o.group ?? "")}/${o.id}`;
const actionValue = (o: PickerOption) => `action:${o.id}`;
const matches = (o: PickerOption, query: string) =>
	[o.name, o.group ?? "", ...(o.keywords ?? [])].some((k) =>
		k.toLowerCase().includes(query.toLowerCase()),
	);
/** The app's classes, `Picker` and its tests find the list's parts by these names. */
const part = (name: "list" | "group" | "group-heading" | "item") => ({
	[`cmdk-${name}`]: "",
});

/** The props a row control (a star) carries; the list lifts them onto one control outside the options. */
interface ControlProps {
	"aria-label": string;
	"aria-pressed"?: boolean;
	disabled?: boolean;
	onPointerDown?: (e: PointerEvent<HTMLButtonElement>) => void;
	onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
	onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * A row control the list can lift: a native button with a name. APG's listbox cannot hold an
 * interactive child, so the row keeps only a pointer copy, hidden from assistive tech and Tab.
 */
function liftable(node: ReactNode): node is ReactElement<ControlProps> {
	return (
		isValidElement<ControlProps>(node) &&
		node.type === "button" &&
		typeof node.props["aria-label"] === "string"
	);
}

/**
 * A picker's rows, with a search field past a few of them. With a search the app's `Command` takes
 * the keys on its input; without one it is a `Listbox`, as `Command` has no keys of its own there.
 */
export function PickerList({
	label,
	options: tileOptions,
	values,
	actions,
	emptyText,
	searchPlaceholder,
	onQuery,
	listTestId,
	pick,
	rail,
	autoFocus = true,
	paneClass,
	search: always,
}: {
	label: string;
	options: PickerOption[];
	values: string[];
	actions?: PickerOption[];
	emptyText: string;
	searchPlaceholder?: string;
	/** The caller searches; the rows then show unfiltered. */
	onQuery?: (query: string) => void;
	listTestId?: string;
	pick: (o: PickerOption) => void;
	rail?: PickerRail;
	/** Off when the surface around the list opens on another part. */
	autoFocus?: boolean;
	/** The rail and list's height, where they share a surface. */
	paneClass?: string;
	/** A search field however few the rows. */
	search?: boolean;
}) {
	const root = useRef<HTMLDivElement>(null);
	const railRef = useRef<HTMLDivElement>(null);
	const controlRef = useRef<HTMLButtonElement>(null);
	const [short] = useState(() => createListboxController<string, boolean>());
	const [controlFocus, setControlFocus] = useState(false);
	const [tile, setTile] = useState(rail?.value);
	const [query, setQuery] = useState("");
	const [highlighted, setHighlighted] = useState("");
	// A refresh can replace a tile without going through the rail's onChange.
	if (tile !== rail?.value) {
		setTile(rail?.value);
		setQuery("");
		setHighlighted("");
	}
	const prepare = query.trim() ? rail?.search : undefined;
	const search = useMemo(() => prepare?.(), [prepare]);
	const options = useMemo(
		() => search?.(query.trim()) ?? tileOptions,
		[query, search, tileOptions],
	);
	const searchable =
		always || !!onQuery || !!rail || options.length >= SEARCH_FROM;
	const hits =
		query && !rail?.search && !onQuery
			? options.filter((o) => matches(o, query))
			: options;
	const groups = Array.from(new Set(hits.map((o) => o.group ?? "")));
	// In the order the groups draw them, which is the order the arrows walk.
	const drawn = groups.flatMap((g) =>
		hits.filter((o) => (o.group ?? "") === g),
	);
	const rows = new Map([
		...drawn.map((o) => [rowValue(o), o] as const),
		...(actions ?? []).map((o) => [actionValue(o), o] as const),
	]);
	const order = [...rows.keys()];
	const startAt = drawn.find((o) => !query && o.id === rail?.start);
	const start = startAt && rowValue(startAt);
	const active = rows.has(highlighted)
		? highlighted
		: (start ?? order[0] ?? "");
	useEffect(() => {
		if (start) revealRow(root.current, start);
	}, [start]);
	const activeRow = drawn.find((o) => rowValue(o) === active);
	const control = liftable(activeRow?.trailing) ? activeRow.trailing : null;
	const toList = () => focusHome(root.current);
	// Unstarring the last Starred row removes the focused control: focus goes back to the search.
	useEffect(() => {
		if (control || !controlFocus) return;
		setControlFocus(false);
		focusHome(root.current);
	}, [control, controlFocus]);
	// A Listbox opens on its chosen row; ours opens on the first. Set before focus arrives.
	const first = order[0];
	useLayoutEffect(() => {
		if (!searchable && first) short.highlight(first);
	}, [searchable, first, short]);
	// The list opens on its search, else on its list: the popover would focus a row's star (#1154).
	useEffect(() => {
		const el = root.current;
		if (autoFocus && el && !el.contains(document.activeElement)) focusHome(el);
	}, [autoFocus]);
	const highlight = (value: string | undefined) => {
		if (value === undefined) return;
		if (searchable) setHighlighted(value);
		else short.highlight(value);
		revealRow(root.current, value);
	};
	const pickValue = (value: string) => {
		const o = rows.get(value);
		if (o) pick(o);
	};

	const content = (
		<>
			{hits.length === 0 && (
				<div role="presentation" className="px-2 py-1.5 text-body text-text-3">
					{search ? "No matches" : emptyText}
				</div>
			)}
			{groups.map((g) => (
				<Group
					key={g || "all"}
					heading={g}
					searchable={searchable}
					className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3"
				>
					{drawn
						.filter((o) => (o.group ?? "") === g)
						.map((o) => (
							<Row
								key={rowValue(o)}
								value={rowValue(o)}
								option={o}
								searchable={searchable}
								active={rowValue(o) === active}
								on={!o.run && values.includes(o.id)}
								onPick={() => {
									// A tap comes without a hover, and the list may stay open.
									highlight(rowValue(o));
									pick(o);
								}}
								toList={toList}
								controlFocused={controlFocus && o === activeRow}
							/>
						))}
				</Group>
			))}
			{actions?.length ? (
				<Group searchable={searchable}>
					<div className="-mx-1 my-1 h-px bg-hairline" />
					{actions.map((o) => (
						<Row
							key={actionValue(o)}
							value={actionValue(o)}
							option={o}
							searchable={searchable}
							active={actionValue(o) === active}
							on={false}
							onPick={() => pick(o)}
							toList={toList}
						/>
					))}
				</Group>
			) : null}
		</>
	);
	// A short list shows whole and the popover scrolls at the room it has; only a searchable one caps itself.
	const listClass = cn(
		"outline-none",
		rail
			? "min-h-0 flex-1 overflow-y-auto"
			: searchable && "max-h-[320px] overflow-y-auto",
	);
	const chosen = drawn
		.filter((o) => !o.run && values.includes(o.id))
		.map(rowValue);
	const shell = {
		tabIndex: -1,
		className: "flex min-h-0 min-w-0 flex-1 flex-col outline-none",
		"data-testid": listTestId,
		// Before the Listbox, which reads Alt or Meta with an arrow as the arrow alone.
		onKeyDownCapture: (e: KeyboardEvent<HTMLDivElement>) => {
			if (searchable || composing(e)) return;
			const to = rowForKey(root.current, e, active, true);
			if (to === undefined) return;
			e.preventDefault();
			e.stopPropagation();
			if (to !== null) highlight(to);
		},
		onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
			if (e.defaultPrevented || composing(e)) return;
			// Edge row control → list: the SDK moves only on its own element's keys, so a key that
			// comes from beside it moves the highlight here.
			const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
			if (by && !(e.target as Element).hasAttribute("cmdk-input")) {
				e.preventDefault();
				const at = order.indexOf(active) + by + order.length;
				highlight(order[at % order.length]);
				return;
			}
			// Edge list → row control: Right at the caret's end (Tab leaves the picker).
			if (e.key !== "ArrowRight" || !plainKey(e) || !caretAt(e).end) return;
			if (e.target === controlRef.current) return;
			// A control the list can't lift stays in its row and takes focus there.
			const target = control
				? controlRef.current
				: root.current?.querySelector<HTMLElement>(
						'[data-active="true"] [data-row-control] button',
					);
			if (!target) return;
			e.preventDefault();
			target.focus();
		},
	};
	const rowControl = control && (
		<RowControl
			control={control}
			controlRef={controlRef}
			toList={toList}
			onFocusChange={setControlFocus}
		/>
	);
	const list = searchable ? (
		<CommandParts.Root
			// Each tile is its own list: its first row is highlighted and the search starts empty.
			key={rail?.value}
			ref={root}
			{...shell}
			data-behaviour="picker"
			label={label}
			loop
			value={active || null}
			onValueChange={(v) => setHighlighted(v ?? "")}
			query={query}
			onQueryChange={(q) => {
				setQuery(q);
				onQuery?.(q);
				setHighlighted("");
			}}
			// `hits` is filtered already: a row the search drops leaves the page, as it does today.
			filter={false}
		>
			<CommandParts.Input
				onKeyDown={(e) => {
					if (composing(e)) return;
					// Edge search → rail: Left at the start of the search, as Right came from it.
					if (!rail || e.key !== "ArrowLeft" || !plainKey(e)) return;
					if (!caretAt(e).start) return;
					e.preventDefault();
					railRef.current
						?.querySelector<HTMLElement>('[aria-selected="true"]')
						?.focus();
				}}
				placeholder={searchPlaceholder ?? `Search ${label.toLowerCase()}`}
				className={ROW_SEARCH}
				data-testid="picker-search"
			/>
			<div className="-mx-1 my-1 h-px bg-hairline" />
			<CommandParts.List tabIndex={-1} className={listClass}>
				{content}
			</CommandParts.List>
			{rowControl}
		</CommandParts.Root>
	) : (
		<div ref={root} {...shell} data-behaviour="picker">
			<Listbox<string, boolean>
				{...part("list")}
				aria-label={label}
				controller={short}
				virtualFocus
				loop
				activation="manual"
				// Choosing the chosen row again still closes the picker: it reports as a removal.
				deselectable
				multiple={chosen.length > 1}
				value={chosen.length > 1 ? chosen : (chosen[0] ?? null)}
				onValueChange={(next, { reason }) => {
					if (reason !== "item-press") return;
					const now = next === null ? [] : [next].flat();
					const pressed =
						chosen.length > 1
							? [...now, ...chosen].filter(
									(v) => now.includes(v) !== chosen.includes(v),
								)
							: now.length
								? now
								: chosen;
					if (pressed.length === 1) pickValue(pressed[0]);
				}}
				onHighlight={(v, { event }) => {
					setHighlighted(v ?? "");
					if (event?.type === "keydown") revealRow(root.current, v);
				}}
				className={listClass}
			>
				{content}
			</Listbox>
			{rowControl}
		</div>
	);
	if (!rail) return list;
	return (
		// Both panes fit the room the popover has, so the rail's foot (Add agent) stays in view.
		<div
			className={cn(
				"flex h-[min(400px,calc(var(--radix-popper-available-height,400px)-8px))]",
				paneClass,
			)}
		>
			<TileRail
				label={rail.label}
				tiles={rail.items.map((t) => ({
					id: t.id,
					name: t.name,
					run: t.run,
					testId: t.testId,
					face: (on) => <TileFace tile={t} on={on} />,
				}))}
				value={rail.value}
				onChange={rail.onChange}
				toSearch={toList}
				railRef={railRef}
			/>
			{list}
		</div>
	);
}

function Group({
	searchable,
	heading,
	children,
	className,
}: {
	searchable: boolean;
	heading?: string;
	children: ReactNode;
	className?: string;
}) {
	if (searchable)
		return (
			<CommandParts.Group heading={heading} className={className}>
				{children}
			</CommandParts.Group>
		);
	return (
		<ListboxGroup {...part("group")} className={className}>
			{heading && (
				<ListboxGroupLabel {...part("group-heading")}>
					{heading}
				</ListboxGroupLabel>
			)}
			{children}
		</ListboxGroup>
	);
}

function TileFace({ tile, on }: { tile: PickerRailItem; on: boolean }) {
	return (
		<>
			{tile.mark ??
				(tile.icon && (
					<tile.icon
						aria-hidden
						className={cn("shrink-0 stroke-[1.75]", MARK_SIZE.row)}
					/>
				))}
			{on && (
				<span
					aria-hidden
					className="absolute top-2 bottom-2 -left-1 w-0.5 rounded-full bg-accent"
				/>
			)}
		</>
	);
}

/**
 * The highlighted row's control (its star), outside the options so assistive tech reaches it
 * as a toggle: its name and pressed state are the row control's own, and it runs that control's
 * handlers. Right from the list reaches it; Left, Up and Down return (Up and Down move the
 * highlight, since they bubble to the list). Enter on it is its own, never a pick.
 */
function RowControl({
	control,
	controlRef,
	toList,
	onFocusChange,
}: {
	control: ReactElement<ControlProps>;
	controlRef: RefObject<HTMLButtonElement | null>;
	toList: () => void;
	onFocusChange: (focused: boolean) => void;
}) {
	const p = control.props;
	return (
		<button
			ref={controlRef}
			type="button"
			tabIndex={-1}
			aria-label={p["aria-label"]}
			aria-pressed={p["aria-pressed"]}
			disabled={p.disabled}
			aria-keyshortcuts="ArrowRight"
			className="sr-only"
			data-testid="picker-row-control"
			onFocus={() => onFocusChange(true)}
			onBlur={() => onFocusChange(false)}
			onKeyDown={(e) => {
				if (composing(e)) return;
				// Enter and Space activate this button natively (one click); the list must not pick (#1154).
				if (e.key === "Enter" || e.key === " ") {
					e.stopPropagation();
					return;
				}
				if (!plainKey(e)) return;
				if (e.key === "ArrowLeft") {
					e.preventDefault();
					toList();
				} else if (e.key === "ArrowUp" || e.key === "ArrowDown") toList();
			}}
			onClick={(e) => {
				// The one activation path (a key, or an assistive tech's activate): the control's own
				// Enter; a click-only control (no key handler) gets its click.
				if (!p.onKeyDown) return p.onClick?.(e);
				const enter = {
					...e,
					key: "Enter",
					preventDefault: () => e.preventDefault(),
					stopPropagation: () => e.stopPropagation(),
				} as unknown as KeyboardEvent<HTMLButtonElement>;
				p.onKeyDown?.(enter);
			}}
		/>
	);
}

function Row({
	option,
	on,
	onPick,
	value,
	searchable,
	active,
	toList,
	controlFocused,
}: {
	option: PickerOption;
	value: string;
	/** In a `Command`, else in a `Listbox`. */
	searchable: boolean;
	/** The highlighted row, which Enter picks. */
	active: boolean;
	on: boolean;
	onPick: () => void;
	toList: () => void;
	/** The one row control outside the list has focus and acts on this row: ring its visible copy. */
	controlFocused?: boolean;
}) {
	const roomy = useMediaQuery("(min-width: 640px)");
	// The SDK's item sets its own pointer handlers, so the hint hangs on a span that fills the row.
	const body = (
		<span className="flex min-w-0 flex-1 items-center gap-2 pl-2">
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
	const trailing = liftable(option.trailing)
		? // The pointer copy: a tap toggles it; keys and assistive tech use the control outside the list.
			cloneElement(option.trailing, {
				tabIndex: -1,
				"aria-hidden": true,
			} as Partial<ControlProps>)
		: option.trailing;
	const item = {
		value,
		label: option.name,
		// The SDK's own marks don't serve: `data-selected` is the chosen row, and `data-highlighted`
		// goes when focus moves to the row's star.
		"data-active": active,
		// Edge row control → list, for a control left in its row (one the list can't lift).
		onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
			if (!(e.target as Element).closest("[data-row-control]")) return;
			if (e.key === "Enter" || e.key === " ") e.stopPropagation();
			if (e.key === "ArrowLeft") e.preventDefault();
			if (["ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)) toList();
		},
		"data-on": on || undefined,
		"data-testid": option.testId ?? `picker-option-${option.id}`,
		className: cn(
			ROW_HEIGHT,
			"flex cursor-default items-stretch gap-1 rounded-control pr-2 text-body text-text-1 select-none [&_svg]:text-text-2",
			active && "bg-surface-3",
		),
	};
	const content = (
		<>
			{option.description ? (
				<Hint label={option.description} side={roomy ? "right" : "top"}>
					{body}
				</Hint>
			) : (
				body
			)}
			{option.trailing && (
				<span
					data-row-control
					data-control-focus={controlFocused || undefined}
					className="flex shrink-0 items-center rounded-control data-[control-focus]:outline-2 data-[control-focus]:outline-accent"
				>
					{trailing}
				</span>
			)}
		</>
	);
	return searchable ? (
		<CommandParts.Item {...item} onSelect={onPick}>
			{content}
		</CommandParts.Item>
	) : (
		<ListboxItem {...part("item")} data-value={value} {...item}>
			{content}
		</ListboxItem>
	);
}
