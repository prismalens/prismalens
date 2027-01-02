// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	MenuContent as SdkContent,
	MenuContextTrigger as SdkContextTrigger,
	MenuGroup as SdkGroup,
	MenuGroupLabel as SdkGroupLabel,
	MenuItem as SdkItem,
	Menu as SdkMenu,
	MenuSeparator as SdkSeparator,
	MenuSub as SdkSub,
	MenuSubContent as SdkSubContent,
	MenuSubTrigger as SdkSubTrigger,
	MenuTrigger as SdkTrigger,
} from "@ui-sdk/react/menu";
import { ChevronRight } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";
import {
	floatState,
	type Openable,
	type Placed,
	POPUP,
	type Rendered,
} from "./part";
import { ROW } from "./row";

const ITEM = cn(
	ROW,
	"relative outline-hidden select-none data-[danger]:text-danger aria-disabled:opacity-50 data-[highlighted]:bg-surface-3",
);
const LIST = cn(POPUP, "w-[220px] p-1");

/**
 * A menu of actions, opened from a button or from a right-click on an area. The page stays
 * usable: a press outside closes the menu and still reaches what it hit. Arrows wrap.
 */
function Menu({ onOpenChange, ...props }: Openable) {
	return (
		<SdkMenu
			modal={false}
			loop
			{...props}
			onOpenChange={(open) => onOpenChange?.(open)}
		/>
	);
}

/** The button that opens the menu. */
function MenuTrigger(props: React.ComponentProps<"button"> & Rendered) {
	return <SdkTrigger {...props} />;
}

/**
 * An area whose menu opens at the pointer on a right-click or a long press, and on Shift+F10 or
 * the Menu key while focus is inside. `render` draws it as the row itself.
 */
function MenuContextTrigger(props: React.ComponentProps<"div"> & Rendered) {
	return <SdkContextTrigger {...props} />;
}

interface ContentProps extends React.ComponentProps<"div">, Placed {
	/** A point in the window to open at, for a menu with no trigger that code opens. */
	at?: { x: number; y: number };
	/** Where focus returns on closing, in place of the trigger. */
	finalFocus?: React.RefObject<HTMLElement | null>;
	/**
	 * How a menu that code opened (through `open` or `defaultOpen`) was asked for: a press puts
	 * focus on the menu, a key on its first item. A press or a key on the trigger needs none.
	 */
	openedBy?: "press" | "key";
}

/** The list's element. The library moves focus only for its own trigger, so code's openings do it here. */
function List({
	open,
	openedBy,
	ref,
	...props
}: React.ComponentProps<"div"> & { open: boolean; openedBy: "press" | "key" }) {
	const box = React.useRef<HTMLDivElement | null>(null);
	React.useEffect(() => {
		const el = box.current;
		if (!open || !el || el.contains(document.activeElement)) return;
		const first = el.querySelector<HTMLElement>(
			'[role^="menuitem"]:not([aria-disabled="true"])',
		);
		((openedBy === "key" && first) || el).focus({ preventScroll: true });
	}, [open, openedBy]);
	return (
		<div
			{...props}
			ref={(el) => {
				box.current = el;
				if (typeof ref === "function") return ref(el);
				if (ref) ref.current = el;
			}}
		/>
	);
}

/**
 * The menu's list, 220 px wide, below its trigger and aligned to its end unless `side` and
 * `align` say otherwise. `aria-label` names it; `className` is layout only; `data-testid` lands
 * on the element with the menu role. A view that owns a behaviour of its own names it with
 * `data-behaviour`.
 */
function MenuContent({
	className,
	at,
	finalFocus,
	openedBy = "press",
	...props
}: ContentProps) {
	return (
		<SdkContent
			side="bottom"
			align="end"
			sideOffset={4}
			collisionPadding={8}
			{...props}
			anchor={at}
			finalFocus={finalFocus && (() => finalFocus.current)}
			className={cn(LIST, className)}
			render={(given, s) => (
				<List
					data-behaviour="ui-menu"
					{...given}
					open={s.open}
					openedBy={openedBy}
					data-float="pop"
					data-state={floatState(s.open)}
				/>
			)}
		/>
	);
}

interface ItemProps extends Omit<React.ComponentProps<"div">, "onSelect"> {
	/** Runs the action, by Enter, Space or a click. */
	onSelect?: () => void;
	/** `false` leaves the menu open after the action. */
	closeOnSelect?: boolean;
	/** Still takes focus, as the menu pattern asks, and runs nothing. */
	disabled?: boolean;
	/** A permanent loss: drawn red. */
	danger?: boolean;
}

/** One action. */
function MenuItem({ onSelect, danger, className, ...props }: ItemProps) {
	return (
		<SdkItem
			{...props}
			onSelect={() => onSelect?.()}
			data-danger={danger || undefined}
			className={cn(ITEM, className)}
		/>
	);
}

/** A hairline between groups of actions; the arrows skip it. */
function MenuSeparator({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<SdkSeparator
			{...props}
			className={cn("mx-1 my-1 h-px bg-hairline", className)}
		/>
	);
}

/** Actions under one `MenuLabel`. */
function MenuGroup(props: React.ComponentProps<"div">) {
	return <SdkGroup {...props} />;
}

/** Names its group; the arrows skip it. */
function MenuLabel({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<SdkGroupLabel
			{...props}
			className={cn("px-2 pt-2 pb-1 text-meta text-text-3", className)}
		/>
	);
}

/** A menu inside the menu: holds one `MenuSubTrigger` and its `MenuSubContent`. */
function MenuSub({ onOpenChange, ...props }: Openable) {
	return (
		<SdkSub loop {...props} onOpenChange={(open) => onOpenChange?.(open)} />
	);
}

/** The item that opens the submenu: on Right, Enter, Space or a rest of the pointer. */
function MenuSubTrigger({
	className,
	children,
	...props
}: React.ComponentProps<"div"> & { disabled?: boolean }) {
	return (
		<SdkSubTrigger
			{...props}
			className={cn(ITEM, "data-[open]:bg-surface-3", className)}
		>
			{children}
			<ChevronRight
				aria-hidden
				className="ml-auto size-3.5 shrink-0 text-text-3"
			/>
		</SdkSubTrigger>
	);
}

/** The submenu's list, beside its trigger. Left and Escape close it alone. */
function MenuSubContent({
	className,
	...props
}: React.ComponentProps<"div"> & Pick<Placed, "collisionPadding">) {
	return (
		<SdkSubContent
			sideOffset={4}
			collisionPadding={8}
			{...props}
			className={cn(LIST, className)}
			render={(given, s) => (
				<div {...given} data-float="pop" data-state={floatState(s.open)} />
			)}
		/>
	);
}

export {
	Menu,
	MenuContent,
	MenuContextTrigger,
	MenuGroup,
	MenuItem,
	MenuLabel,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
};
