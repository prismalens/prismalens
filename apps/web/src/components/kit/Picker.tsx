// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ChevronDown, Lock, type LucideIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Hint } from "@/components/shared/Hint";
import { lazyModule } from "@/lib/lazy";
import { cn } from "@/lib/utils";
import { type FactId, fact as factAttr } from "./fact";
import { KitPopover } from "./Popover";
import { Text } from "./Text";

const TOLD_MS = 3000;

export interface PickerOption {
	id: string;
	name: string;
	/** Shown only as a tooltip on the row (pattern sheet §5). */
	description?: string;
	icon?: LucideIcon;
	/** A brand mark or other node in place of a Lucide icon. */
	mark?: ReactNode;
	/** Rows with a group sit under its name; the name is the only heading. */
	group?: string;
	/** A caution the row carries: a warn mark, its words in the tooltip. */
	warn?: boolean;
	/** One control at the row's end, such as a star; it must stop the row's own select. */
	trailing?: ReactNode;
	/** An action row: selecting it runs this instead of choosing the row. */
	run?: () => void;
	/** Extra words the search matches, such as the model id. */
	keywords?: string[];
	testId?: string;
}

/** A tile on a picker's rail: it shows its own rows, or runs an action (Add agent). */
export interface PickerRailItem {
	id: string;
	name: string;
	mark?: ReactNode;
	icon?: LucideIcon;
	run?: () => void;
	testId?: string;
}

/** A column of tiles beside the list; search can span its tiles. */
export interface PickerRail {
	label: string;
	items: PickerRailItem[];
	/** Prepare a cross-tile search only while the person is typing. */
	search?: () => (query: string) => PickerOption[];
	/** The row the shown tile opens on, in place of its first. */
	start?: string;
	value: string;
	onChange: (id: string) => void;
}

/** The list and its search load when a picker first opens (#1101 category 12). */
export const pickerList = lazyModule(() => import("./PickerList"));

export { composing } from "@/lib/edges";

/**
 * A composer picker (model, effort, permission): a quiet trigger and a
 * 280 px list opening upward, one icon and a name per row, the current one
 * checked. A locked picker keeps its trigger and says why in the tooltip.
 */
export function Picker({
	label,
	options,
	value,
	onChange,
	locked,
	disabled,
	display,
	actions,
	emptyText = "No match",
	searchPlaceholder,
	onQuery,
	side = "top",
	compact,
	short,
	open,
	onOpenChange,
	testId,
	listTestId,
	fact,
	rail,
	hint,
	inline,
	state,
}: {
	/** The control's name for screen readers and the search placeholder. */
	label: string;
	options: PickerOption[];
	/** The current row, or one per group where a picker holds two choices. */
	value: string | string[];
	onChange: (id: string) => void;
	/** Why the choice is fixed; set, the picker shows a lock and does not open. */
	locked?: string;
	/** Off for a moment (the box is sending), with no reason to give. */
	disabled?: boolean;
	/** What the trigger shows when it is not the current row's own name and icon. */
	display?: {
		name: string;
		icon?: LucideIcon;
		mark?: ReactNode;
		/** The trigger's whole label, when it says more than the control and the name. */
		label?: string;
	};
	/** What the display's mark says, as `data-mark-state`; Radix owns `data-state`. */
	state?: string;
	/** Action rows under a hairline at the end, such as "Add agent". */
	actions?: PickerOption[];
	emptyText?: string;
	searchPlaceholder?: string;
	/** The caller searches: it hears each typed query and answers with the options that match. */
	onQuery?: (query: string) => void;
	side?: "top" | "bottom";
	/** On a phone the trigger is its icon alone; the name stays in its label. */
	compact?: boolean;
	/** On a phone the trigger shows this shorter name; the full one stays in its label. */
	short?: (name: string) => string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	testId?: string;
	listTestId?: string;
	/** The fact the trigger shows, from `registry/closed/fact.ts`. */
	fact?: FactId;
	/** A rail of tiles beside the list, each showing its own rows. */
	rail?: PickerRail;
	/** Words after the name in the trigger's tip and label, such as the agent a model runs on. */
	hint?: string;
	/** The trigger is words inside a sentence, in its type and size; `blank` when nothing is chosen yet. */
	inline?: "chosen" | "blank";
}) {
	const [own, setOwn] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	// A click on a locked picker shows its reason, where a hover never comes (a tap, a key).
	const [told, setTold] = useState(false);
	useEffect(() => {
		if (!told) return;
		const t = setTimeout(() => setTold(false), TOLD_MS);
		return () => clearTimeout(t);
	}, [told]);
	const isOpen = locked || disabled ? false : (open ?? own);
	const setOpen = (o: boolean) => {
		if (locked || disabled) return;
		setOwn(o);
		onOpenChange?.(o);
	};
	const List = pickerList.useLoaded(isOpen)?.PickerList;
	const values = Array.isArray(value) ? value : [value];
	const current = options.find((o) => values.includes(o.id));
	const shown = display ?? current;
	const name = shown?.name ?? label;
	const tip =
		display?.label ??
		(hint && inline
			? `${label}: ${hint}`
			: hint
				? `${label}: ${shown?.name ?? "none"} · ${hint}`
				: undefined);
	const nameClass = cn(compact && "max-sm:sr-only", short && "max-sm:hidden");
	// On a phone the trigger is as wide as its 48 px tap area, so that area never reaches a neighbour;
	// `!` beats tokens.css's unlayered 36 px touch minimum.
	const trigger = (
		<button
			ref={triggerRef}
			type="button"
			aria-label={tip ?? `${label}: ${shown?.name ?? "none"}`}
			data-mark-state={state}
			aria-disabled={locked ? true : undefined}
			disabled={disabled && !locked}
			data-testid={testId}
			{...factAttr(fact)}
			data-locked={locked ? "" : undefined}
			onClick={locked ? () => setTold(true) : undefined}
			onBlur={locked ? () => setTold(false) : undefined}
			className={cn(
				inline
					? cn(
							"inline-flex max-w-[16em] min-w-0 items-center gap-1 rounded-control px-1 -mx-1 hover:bg-surface-2 data-[state=open]:bg-surface-2",
							inline === "blank" ? "text-text-3" : "text-text-1",
						)
					: "inline-flex h-7 max-w-[220px] min-w-0 shrink-0 items-center max-sm:h-11 max-sm:min-w-12! max-sm:max-w-[140px] max-sm:justify-center gap-1.5 has-[[data-clear-space]]:gap-2 rounded-control px-2 text-body font-medium text-text-2 disabled:text-text-3 data-[state=open]:bg-surface-3 data-[state=open]:text-text-1",
				locked || disabled
					? "cursor-default"
					: !inline && "hover:bg-surface-3 hover:text-text-1",
			)}
		>
			{!inline && <OptionIcon option={shown} />}
			{locked ? (
				<span className={cn("truncate", nameClass)}>{name}</span>
			) : (
				// On touch it stays one line: the tap opens the list, which names it whole.
				<Text
					overflow="truncate"
					told={!!tip}
					className={cn(
						"pointer-coarse:whitespace-nowrap pointer-coarse:break-normal",
						nameClass,
					)}
				>
					{name}
				</Text>
			)}
			{short && !compact && (
				<span aria-hidden className="truncate sm:hidden">
					{short(name)}
				</span>
			)}
			{locked ? (
				<Lock
					aria-hidden
					className="size-3.5 shrink-0 stroke-[1.75] text-text-3"
				/>
			) : (
				<ChevronDown
					aria-hidden
					className={cn(
						"shrink-0 stroke-[1.75]",
						inline ? "-ml-0.5 size-4" : "size-3.5 text-text-3",
						compact && "max-sm:hidden",
					)}
				/>
			)}
		</button>
	);
	// A compact locked picker can't change and a phone can't hover its reason: it hides there.
	if (locked && compact)
		return (
			<span className="contents max-sm:hidden">
				<Hint label={locked} side={side} open={told}>
					{trigger}
				</Hint>
			</span>
		);
	if (locked)
		return (
			<Hint label={locked} side={side} open={told}>
				{trigger}
			</Hint>
		);

	const pick = (o: PickerOption) => {
		setOpen(false);
		if (o.run) o.run();
		else if (!values.includes(o.id)) onChange(o.id);
	};
	return (
		<KitPopover
			trigger={trigger}
			family={rail ? "rail" : "picker"}
			side={side}
			label={label}
			hint={tip}
			open={isOpen}
			onOpenChange={setOpen}
			dismiss="tab-out"
			contentProps={{
				// PickerList owns opening focus (search or list); Radix would pull it to Content or Rail.
				onOpenAutoFocus: (e) => e.preventDefault(),
			}}
		>
			{List && (
				<List
					label={label}
					options={options}
					values={values}
					actions={actions}
					emptyText={emptyText}
					searchPlaceholder={searchPlaceholder}
					onQuery={onQuery}
					listTestId={listTestId}
					pick={pick}
					rail={rail}
				/>
			)}
		</KitPopover>
	);
}

export function OptionIcon({
	option,
}: {
	option?: Pick<PickerOption, "icon" | "mark">;
}) {
	if (option?.mark)
		return <span className="flex shrink-0 items-center">{option.mark}</span>;
	if (option?.icon)
		return (
			<option.icon aria-hidden className="size-3.5 shrink-0 stroke-[1.75]" />
		);
	return null;
}
