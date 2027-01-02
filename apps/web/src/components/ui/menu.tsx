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
import type * as React from "react";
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
	"relative outline-hidden select-none data-[danger]:text-danger data-[disabled]:opacity-50 data-[highlighted]:bg-surface-3",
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
 * An area whose menu opens at the pointer on a right-click, and on Shift+F10 or the Menu key
 * while focus is inside. `render` draws it as the row itself.
 */
function MenuContextTrigger(props: React.ComponentProps<"div"> & Rendered) {
	return <SdkContextTrigger {...props} />;
}

/**
 * The menu's list, 220 px wide, below its trigger and aligned to its end unless `side` and
 * `align` say otherwise. `aria-label` names it; `className` is layout only; `data-testid` lands
 * on the element with the menu role.
 */
function MenuContent({
	className,
	...props
}: React.ComponentProps<"div"> & Placed) {
	return (
		<SdkContent
			side="bottom"
			align="end"
			sideOffset={4}
			collisionPadding={8}
			{...props}
			className={cn(LIST, className)}
			render={(given, s) => (
				<div
					{...given}
					data-float="pop"
					data-behaviour="ui-menu"
					data-state={floatState(s.open)}
				/>
			)}
		/>
	);
}

interface ItemProps
	extends Omit<React.ComponentProps<"div">, "onSelect" | "onClick"> {
	/** Runs the action, by Enter, Space or a click. It is the one way in: an item takes no `onClick`. */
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
			<span className="min-w-0 flex-1">{children}</span>
			<ChevronRight aria-hidden className="size-3.5 shrink-0 text-text-3" />
		</SdkSubTrigger>
	);
}

/** The submenu's list, beside its trigger. Left and Escape close it alone. */
function MenuSubContent({ className, ...props }: React.ComponentProps<"div">) {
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
