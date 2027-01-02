// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	Combobox as SdkCombobox,
	ComboboxContent as SdkContent,
	ComboboxEmpty as SdkEmpty,
	ComboboxGroup as SdkGroup,
	ComboboxGroupLabel as SdkGroupLabel,
	ComboboxInput as SdkInput,
	ComboboxItem as SdkItem,
	ComboboxItemIndicator as SdkItemIndicator,
	ComboboxList as SdkList,
	ComboboxTrigger as SdkTrigger,
	ComboboxValue as SdkValue,
} from "@ui-sdk/react/combobox";
import { Check } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";
import {
	floatState,
	type Openable,
	type Placed,
	POPUP,
	type Rendered,
} from "./part";
import { ROW, ROW_SEARCH } from "./row";

/** The button the popup hangs from and focus returns to. */
const Opener = React.createContext<{
	button: HTMLButtonElement | null;
	setButton: (button: HTMLButtonElement | null) => void;
}>({ button: null, setButton: () => {} });

/** The closes in which focus already went where the person sent it. */
const LEFT = new Set(["focus-out", "outside-press", "window-blur"]);

interface ComboboxProps extends Openable {
	/** The chosen option's value; `null` is no choice. Pass it to control the choice. */
	value?: string | null;
	defaultValue?: string | null;
	onValueChange?: (value: string | null) => void;
	disabled?: boolean;
}

/**
 * One choice from a list that typing narrows. A button shows the choice and opens a popup that
 * holds the search field and the options; the page stays usable while it is open.
 */
function Combobox({
	value,
	defaultValue,
	onValueChange,
	onOpenChange,
	children,
	...props
}: ComboboxProps) {
	const [button, setButton] = React.useState<HTMLButtonElement | null>(null);
	const [query, setQuery] = React.useState("");
	const opener = React.useMemo(() => ({ button, setButton }), [button]);
	return (
		<Opener value={opener}>
			<SdkCombobox<string, false>
				loop
				autoHighlight="always"
				{...props}
				value={value}
				defaultValue={defaultValue}
				onValueChange={(next) => onValueChange?.(next)}
				query={query}
				// Only typing writes the search: the library also puts the chosen label there on closing.
				onQueryChange={(next, details) => {
					if (details.reason === "input-change") setQuery(next);
				}}
				onOpenChange={(open, details) => {
					onOpenChange?.(open);
					// Each opening starts from the whole list, not from the last search.
					if (open) setQuery("");
					// The search field goes with the popup, and focus with it unless it is put back.
					else if (!LEFT.has(details.reason)) button?.focus();
				}}
				// Cleared once closed too: an opening the parent starts never comes through here.
				onOpenChangeComplete={(open) => {
					if (!open) setQuery("");
				}}
			>
				{children}
			</SdkCombobox>
		</Opener>
	);
}

/** The button that shows the choice and opens the list. */
function ComboboxTrigger(
	props: Omit<React.ComponentProps<"button">, "ref"> & Rendered,
) {
	const { setButton } = React.use(Opener);
	return <SdkTrigger aria-haspopup="listbox" {...props} ref={setButton} />;
}

/** The chosen option's label, or `placeholder` while nothing is chosen. */
function ComboboxValue({ placeholder }: { placeholder: string }) {
	return <SdkValue>{(state) => state.label || placeholder}</SdkValue>;
}

/**
 * The popup, below its button and aligned to its start: the search field, then the options,
 * which alone scroll. `className` is layout only; `data-testid` lands on the popup.
 */
function ComboboxContent({
	className,
	...props
}: React.ComponentProps<"div"> & Placed) {
	const { button } = React.use(Opener);
	return (
		<SdkContent
			side="bottom"
			align="start"
			sideOffset={4}
			collisionPadding={8}
			{...props}
			anchor={button}
			className={cn(
				POPUP,
				"flex w-[260px] flex-col overflow-hidden",
				className,
			)}
			render={(given, s) => (
				<div
					{...given}
					data-float="pop"
					data-behaviour="ui-combobox"
					data-state={floatState(s.open)}
				/>
			)}
		/>
	);
}

/** The search field at the top of the popup. Focus stays here while the arrows move the highlight. */
function ComboboxSearch({
	className,
	...props
}: Omit<
	React.ComponentProps<"input">,
	"value" | "defaultValue" | "readOnly" | "children"
>) {
	return (
		<SdkInput
			autoFocus
			{...props}
			className={cn(ROW_SEARCH, "shrink-0 px-3", className)}
		/>
	);
}

/** The options. `aria-label` names the list. */
function ComboboxList({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<SdkList
			{...props}
			className={cn("min-h-0 flex-1 overflow-y-auto p-1", className)}
		/>
	);
}

interface ItemProps extends React.ComponentProps<"div"> {
	/** What the choice becomes. */
	value: string;
	/** The text the button shows and typing matches, where the children are more than that text. */
	label?: string;
	/** More words typing matches. */
	keywords?: string[];
	/** The arrows skip it and a click chooses nothing. */
	disabled?: boolean;
}

/** One option; the chosen one carries a tick. */
function ComboboxItem({ className, children, ...props }: ItemProps) {
	return (
		<SdkItem
			{...props}
			className={cn(
				ROW,
				"relative outline-hidden select-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-3",
				className,
			)}
		>
			<span className="min-w-0 flex-1 truncate">{children}</span>
			<SdkItemIndicator>
				<Check aria-hidden className="size-3.5 shrink-0 text-text-2" />
			</SdkItemIndicator>
		</SdkItem>
	);
}

/** Options under one `ComboboxLabel`; a group with no match is not drawn. */
function ComboboxGroup(props: React.ComponentProps<"div">) {
	return <SdkGroup {...props} />;
}

/** Names its group. */
function ComboboxLabel({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<SdkGroupLabel
			{...props}
			className={cn("px-2 pt-2 pb-1 text-meta text-text-3", className)}
		/>
	);
}

/** What the popup says while no option matches. */
function ComboboxEmpty({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<SdkEmpty
			{...props}
			className={cn("px-3 py-2 text-body text-text-3", className)}
		/>
	);
}

export {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxSearch,
	ComboboxTrigger,
	ComboboxValue,
};
