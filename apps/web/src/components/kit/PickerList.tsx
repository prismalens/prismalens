// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Command,
	CommandGroup,
	CommandGroupLabel,
	CommandInput,
	CommandItem,
	CommandList,
} from "@ui-sdk/react/command";
import {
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
	useMemo,
	useRef,
	useState,
} from "react";
import { Hint } from "@/components/shared/Hint";
import { MARK_SIZE } from "@/components/shared/mark-size";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { caretAt, composing, plainKey } from "./edges";
import {
	OptionIcon,
	type PickerOption,
	type PickerRail,
	type PickerRailItem,
} from "./Picker";
import { ROW_HEIGHT, ROW_SEARCH } from "./row";
import { TileRail } from "./TileRail";

/** Past this many rows the picker gets a search field. */
const SEARCH_FROM = 9;

/** Focuses the picker's search, else its list. */
function focusHome(root: HTMLElement | null) {
	(
		root?.querySelector<HTMLElement>("[cmdk-input]") ??
		root?.querySelector<HTMLElement>("[cmdk-list]")
	)?.focus();
}

const rowValue = (o: PickerOption) => `${o.group ?? ""}\u0000${o.id}`;
/** The SDK's item value: it makes element ids of it, so no NUL. */
const itemValue = (o: PickerOption) => `${o.group ?? ""}/${o.id}`;
const matches = (words: string[] | undefined, query: string) =>
	!!words?.some((k) => k.toLowerCase().includes(query.toLowerCase()));
// The pane and hairline classes read these; so do AgentControl and the tests.
const HEADING = { "cmdk-group-heading": "" };
const GROUP =
	"[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3";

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

/** A picker's searchable list: loaded when the picker first opens (#1101 category 12). */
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
	const groups = Array.from(new Set(options.map((o) => o.group ?? "")));
	const searchable =
		always || !!onQuery || !!rail || options.length >= SEARCH_FROM;
	const toList = () => focusHome(root.current);
	const local = !rail?.search && !onQuery;
	const hits = local
		? options.filter((o) =>
				matches([o.name, o.group ?? "", ...(o.keywords ?? [])], query),
			)
		: options;
	// The SDK reports no first highlight when controlled, so the first shown row is named here.
	const shown = [
		...hits.map(itemValue),
		...(actions ?? []).map((o) => `action:${o.id}`),
	];
	const active = shown.includes(highlighted) ? highlighted : (shown[0] ?? "");
	const activeRow = options.find((o) => itemValue(o) === active);
	const control = liftable(activeRow?.trailing) ? activeRow.trailing : null;
	// Unstarring the last Starred row removes the focused control: focus goes back to the search.
	useEffect(() => {
		if (control || !controlFocus) return;
		setControlFocus(false);
		focusHome(root.current);
	}, [control, controlFocus]);
	// The list opens on its search, else on its list: the popover would focus a row's star (#1154).
	useEffect(() => {
		const el = root.current;
		if (autoFocus && el && !el.contains(document.activeElement)) focusHome(el);
	}, [autoFocus]);
	const none = hits.length === 0;
	const Group = searchable ? CommandGroup : ListboxGroup;
	const GroupLabel = searchable ? CommandGroupLabel : ListboxGroupLabel;
	const rows = (
		<>
			{groups.map((g) => (
				<Group key={g || "all"} className={GROUP} {...{ "cmdk-group": "" }}>
					{g && <GroupLabel {...HEADING}>{g}</GroupLabel>}
					{options
						.filter((o) => (o.group ?? "") === g)
						.map((o) => (
							<Row
								key={`${g}:${o.id}`}
								option={o}
								searchable={searchable}
								highlighted={itemValue(o) === active}
								on={!o.run && values.includes(o.id)}
								onPick={() => pick(o)}
								controlFocused={controlFocus && o === activeRow}
							/>
						))}
				</Group>
			))}
			{actions?.length ? (
				<Group {...{ "cmdk-group": "" }}>
					<div className="-mx-1 my-1 h-px bg-hairline" />
					{actions.map((o) => (
						<Row
							key={`action:${o.id}`}
							option={o}
							searchable={searchable}
							highlighted={`action:${o.id}` === active}
							on={false}
							onPick={() => pick(o)}
							always
						/>
					))}
				</Group>
			) : null}
		</>
	);
	const empty = none && (
		<div className="px-2 py-1.5 text-body text-text-3">
			{search ? "No matches" : emptyText}
		</div>
	);
	const rowControl = control && (
		<RowControl
			control={control}
			controlRef={controlRef}
			toList={toList}
			onFocusChange={setControlFocus}
		/>
	);
	// Edge row control → list, for a control left in its row (one the list can't lift).
	const inRowKeys = (e: KeyboardEvent<HTMLElement>) => {
		if (!(e.target as Element).closest("[data-row-control]")) return;
		if (e.key === "Enter") e.stopPropagation();
		if (e.key === "ArrowLeft") e.preventDefault();
		if (["ArrowLeft", "ArrowUp", "ArrowDown"].includes(e.key)) toList();
	};
	// A short list shows whole and the popover scrolls at the room it has; only a searchable one caps itself.
	const listClass = cn(
		"outline-none",
		rail
			? "min-h-0 flex-1 overflow-y-auto"
			: searchable && "max-h-[320px] overflow-y-auto",
	);
	const shell = {
		ref: root,
		tabIndex: -1,
		className: "flex min-h-0 min-w-0 flex-1 flex-col outline-none",
		"data-testid": listTestId,
		"data-behaviour": "picker",
		onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
			// Edge list → row control: Right at the caret's end (Tab leaves the picker).
			if (e.key !== "ArrowRight" || !plainKey(e) || !caretAt(e).end) return;
			if (e.target === controlRef.current) return;
			// A control the list can't lift stays in its row and takes focus there.
			const target = control
				? controlRef.current
				: root.current?.querySelector<HTMLElement>(
						'[cmdk-item][data-selected="true"] [data-row-control] button',
					);
			if (!target) return;
			e.preventDefault();
			target.focus();
		},
	};
	const list = searchable ? (
		<Command
			// Each tile is its own list: its first row is highlighted and the search starts empty.
			key={rail?.value}
			{...shell}
			loop
			value={active || null}
			onValueChange={(v) => setHighlighted(v ?? "")}
			query={query}
			onQueryChange={(q) => {
				setQuery(q);
				setHighlighted("");
				onQuery?.(q);
			}}
			filter={
				local
					? (item, q) =>
							item.value.startsWith("action:") || matches(item.keywords, q)
					: false
			}
		>
			<CommandInput
				aria-label={label}
				onKeyDown={(e) => {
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
				{...{ "cmdk-input": "" }}
			/>
			<div className="-mx-1 my-1 h-px bg-hairline" />
			<CommandList
				tabIndex={-1}
				onKeyDown={inRowKeys}
				className={listClass}
				{...{ "cmdk-list": "" }}
			>
				{empty}
				{rows}
			</CommandList>
			{rowControl}
		</Command>
	) : (
		<div key={rail?.value} {...shell}>
			<Listbox
				virtualFocus
				loop
				activation="manual"
				aria-label={label}
				// Never selected, so every Enter, Space or click reports, the current row's too.
				value={null as string | null}
				onValueChange={(v) => {
					const o =
						options.find((x) => itemValue(x) === v) ??
						actions?.find((x) => `action:${x.id}` === v);
					if (o) pick(o);
				}}
				onHighlight={(v) => setHighlighted(v ?? "")}
				onKeyDown={inRowKeys}
				className={listClass}
				{...{ "cmdk-list": "" }}
			>
				{empty}
				{rows}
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
	always,
	controlFocused,
	searchable,
	highlighted,
}: {
	searchable: boolean;
	highlighted: boolean;
	option: PickerOption;
	on: boolean;
	onPick: () => void;
	/** Shown whatever the search says (an action row). */
	always?: boolean;
	/** The one row control outside the list has focus and acts on this row: ring its visible copy. */
	controlFocused?: boolean;
}) {
	const roomy = useMediaQuery("(min-width: 640px)");
	// cmdk's item sets its own pointer handlers, so the hint hangs on a span that fills the row.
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
	const value = always ? `action:${option.id}` : itemValue(option);
	const props = {
		value,
		label: option.name,
		keywords: [option.name, option.group ?? "", ...(option.keywords ?? [])],
		"cmdk-item": "",
		"data-value": always ? `action:${option.id}` : rowValue(option),
		"data-selected": highlighted,
		"aria-selected": highlighted,
		"data-on": on || undefined,
		"data-testid": option.testId ?? `picker-option-${option.id}`,
		className: cn(
			ROW_HEIGHT,
			"flex cursor-default items-stretch gap-1 rounded-control pr-2 text-body text-text-1 select-none data-[selected=true]:bg-surface-3 [&_svg]:text-text-2",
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
		<CommandItem {...props} onSelect={onPick}>
			{content}
		</CommandItem>
	) : (
		<ListboxItem {...props}>{content}</ListboxItem>
	);
}
