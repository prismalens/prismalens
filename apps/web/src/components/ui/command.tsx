// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The one `Command` of the app, on `@ui-sdk/react`: its bare parts, then the palette's look. */
import {
	createCommandController,
	CommandEmpty as SdkEmpty,
	CommandGroup as SdkGroup,
	CommandGroupLabel as SdkGroupLabel,
	CommandInput as SdkInput,
	CommandItem as SdkItem,
	CommandList as SdkList,
	Command as SdkRoot,
	CommandSeparator as SdkSeparator,
} from "@ui-sdk/react/command";
import { Search } from "lucide-react";
import * as React from "react";
import { composing } from "@/components/kit/edges";
import { cn } from "@/lib/utils";

type Keys = React.KeyboardEventHandler<HTMLDivElement>;
const RootContext = React.createContext<{
	label?: string;
	onInputKey: React.KeyboardEventHandler<HTMLInputElement>;
	/** Highlights the first row when the highlighted one is not on the page. */
	settle: () => void;
}>({ onInputKey: () => {}, settle: () => {} });

/** The shown rows that can be picked, in page order. */
const rowsOf = (root: HTMLElement | null) =>
	Array.from(
		root?.querySelectorAll<HTMLElement>(
			'[cmdk-item]:not([hidden], [aria-disabled="true"])',
		) ?? [],
		(el) => el.dataset.value ?? "",
	);

/** The SDK scrolls a row into its nearest scroller only; a popover around that one must follow. */
export function revealRow(root: HTMLElement | null, value: string | null) {
	Array.from(root?.querySelectorAll<HTMLElement>("[cmdk-item]") ?? [])
		.find((el) => el.dataset.value === value)
		?.scrollIntoView({ block: "nearest" });
}

/** The first row of the next group that way with a row to pick; none past the last. */
function groupStep(root: HTMLElement | null, from: string, by: number) {
	const groups = Array.from(
		root?.querySelectorAll<HTMLElement>("[cmdk-group]") ?? [],
		rowsOf,
	).filter((rows) => rows.length);
	const at = groups.findIndex((rows) => rows.includes(from));
	return at < 0 ? undefined : groups[at + by]?.[0];
}

/**
 * The row for a key the SDK leaves out: Home, End, Control with N, J, P or K, Meta with an arrow to
 * an end, Alt with an arrow by group, else by row. Undefined is another key; null has nowhere to go
 * and is still ours, or Control+N would open a window.
 */
export function rowForKey(
	root: HTMLElement | null,
	e: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey">,
	from: string,
	loop: boolean,
) {
	const rows = rowsOf(root);
	const arrow = { ArrowDown: 1, ArrowUp: -1 }[e.key];
	if (e.key === "Home" || (arrow === -1 && e.metaKey)) return rows[0] ?? null;
	if (e.key === "End" || (arrow === 1 && e.metaKey)) return rows.at(-1) ?? null;
	const by = e.altKey
		? arrow
		: e.ctrlKey
			? { n: 1, j: 1, p: -1, k: -1 }[e.key]
			: undefined;
	if (!by) return;
	const next = rows.indexOf(from) + by;
	const step = loop ? rows.at(next % rows.length) : rows[next];
	return (e.altKey && groupStep(root, from, by)) || (step ?? null);
}

type RootProps = Omit<
	React.ComponentProps<typeof SdkRoot>,
	"controller" | "onKeyDown" | "children" | "className"
> & {
	/** The search field's name for screen readers. */
	label?: string;
	/** Runs before the list's own keys, which `preventDefault` stops. */
	onKeyDown?: Keys;
	className?: string;
	children?: React.ReactNode;
};

function Root({
	label,
	loop = false,
	value,
	onValueChange,
	onKeyDown,
	children,
	ref,
	...props
}: RootProps) {
	const root = React.useRef<HTMLDivElement | null>(null);
	const [controller] = React.useState(createCommandController);
	const keys = React.useRef(onKeyDown);
	keys.current = onKeyDown;
	const wraps = React.useRef(loop);
	wraps.current = loop;
	const context = React.useMemo(() => {
		let settling = false;
		return {
			label,
			// The SDK takes a key on the input, before it could reach the root's own handler.
			onInputKey: (e: React.KeyboardEvent<HTMLInputElement>) => {
				keys.current?.(e as unknown as React.KeyboardEvent<HTMLDivElement>);
				if (e.defaultPrevented || composing(e)) return;
				// The SDK leaves Home and End to the caret and has Control+N and P on Apple only.
				const from = controller.getValue() ?? "";
				const to = rowForKey(root.current, e, from, wraps.current);
				if (to === undefined) return;
				e.preventDefault();
				if (to === null) return;
				controller.setValue(to, {
					reason: "list-navigation",
					event: e.nativeEvent,
				});
			},
			settle: () => {
				// Every row that comes or goes asks; the first of them answers for all.
				if (settling) return;
				settling = true;
				queueMicrotask(() => {
					settling = false;
				});
				const rows = rowsOf(root.current);
				const at = controller.getValue();
				if (rows.length && (at == null || !rows.includes(at)))
					controller.setValue(rows[0]);
			},
		};
	}, [controller, label]);
	// A caller's value may name no row.
	React.useEffect(() => {
		if (value !== undefined) context.settle();
	}, [context, value]);
	return (
		<RootContext.Provider value={context}>
			<SdkRoot
				{...props}
				ref={(el: HTMLDivElement | null) => {
					root.current = el;
					if (typeof ref === "function") return ref(el);
					if (ref) ref.current = el;
				}}
				controller={controller}
				loop={loop}
				value={value}
				onValueChange={(v, details) => {
					onValueChange?.(v, details);
					if (details.event?.type === "keydown") revealRow(root.current, v);
				}}
				cmdk-root=""
				onKeyDown={(e) => {
					if (!(e.target as Element).hasAttribute("cmdk-input")) onKeyDown?.(e);
				}}
			>
				{children}
			</SdkRoot>
		</RootContext.Provider>
	);
}

type InputProps = Omit<
	React.ComponentProps<typeof SdkInput>,
	"value" | "onKeyDown"
> & { onKeyDown?: React.KeyboardEventHandler<HTMLInputElement> };

function Input({ onKeyDown, ...props }: InputProps) {
	const { label, onInputKey } = React.useContext(RootContext);
	return (
		<SdkInput
			aria-label={label}
			{...props}
			cmdk-input=""
			onKeyDown={(e) => {
				onKeyDown?.(e);
				if (!e.defaultPrevented) onInputKey(e);
			}}
		/>
	);
}

function List(props: React.ComponentProps<typeof SdkList>) {
	return <SdkList {...props} cmdk-list="" />;
}

type GroupProps = Omit<React.ComponentProps<typeof SdkGroup>, "children"> & {
	heading?: React.ReactNode;
	children?: React.ReactNode;
};

function Group({ heading, children, ...props }: GroupProps) {
	return (
		<SdkGroup {...props} cmdk-group="">
			{heading && (
				<SdkGroupLabel cmdk-group-heading="">{heading}</SdkGroupLabel>
			)}
			{children}
		</SdkGroup>
	);
}

type ItemProps = Omit<
	React.ComponentProps<typeof SdkItem>,
	"value" | "render" | "onSelect" | "className"
> & { value: string; onSelect?: () => void; className?: string };

function Item({ value, disabled = false, onSelect, ...props }: ItemProps) {
	const { settle } = React.useContext(RootContext);
	React.useEffect(() => {
		settle();
		return settle;
	}, [settle]);
	// A row that can no longer be picked gives up the highlight.
	React.useEffect(() => {
		if (disabled) settle();
	}, [disabled, settle]);
	return (
		<SdkItem
			{...props}
			value={value}
			disabled={disabled}
			onSelect={() => onSelect?.()}
			cmdk-item=""
			data-value={value}
			data-disabled={disabled}
			// The SDK writes an empty `data-disabled`; the app's classes and tests read "true".
			render={
				disabled
					? (given) => <div {...given} data-disabled={true} />
					: undefined
			}
		/>
	);
}

/** The parts without a look, for a list that has its own (the kit's picker). */
export const CommandParts = { Root, Input, List, Group, Item };

function Command({ className, ...props }: RootProps) {
	return (
		<Root
			data-slot="command"
			className={cn(
				"flex h-full w-full flex-col overflow-hidden text-text-1",
				className,
			)}
			{...props}
		/>
	);
}

function CommandInput({
	className,
	...props
}: InputProps & { className?: string }) {
	return (
		<div
			data-slot="command-input-wrapper"
			className="flex h-10 shrink-0 items-center gap-2 px-3 text-text-3 shadow-[0_1px_0_var(--hairline)]"
		>
			<Search className="size-3.5 shrink-0" aria-hidden />
			<Input
				data-slot="command-input"
				className={cn(
					"h-9 w-full min-w-0 bg-transparent text-body text-text-1 outline-none placeholder:text-text-3 disabled:cursor-not-allowed",
					className,
				)}
				{...props}
			/>
		</div>
	);
}

function CommandList({
	className,
	...props
}: React.ComponentProps<typeof SdkList> & { className?: string }) {
	return (
		<List
			data-slot="command-list"
			className={cn(
				"min-h-0 flex-1 scroll-py-2 overflow-x-hidden overflow-y-auto p-2",
				className,
			)}
			{...props}
		/>
	);
}

function CommandEmpty({
	className,
	...props
}: React.ComponentProps<typeof SdkEmpty> & { className?: string }) {
	return (
		<SdkEmpty
			data-slot="command-empty"
			cmdk-empty=""
			// Always on the page, so a screen reader hears it change; it takes room only when it speaks.
			className={cn(
				"hidden px-3 py-2 text-body text-text-2 data-[empty]:block",
				className,
			)}
			{...props}
		/>
	);
}

function CommandGroup({
	className,
	...props
}: GroupProps & { className?: string }) {
	return (
		<Group
			data-slot="command-group"
			className={cn(
				"overflow-hidden py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-meta [&_[cmdk-group-heading]]:text-text-3",
				className,
			)}
			{...props}
		/>
	);
}

function CommandSeparator({
	className,
	...props
}: React.ComponentProps<typeof SdkSeparator> & { className?: string }) {
	return (
		<SdkSeparator
			data-slot="command-separator"
			className={cn("mx-1.5 my-1 h-px bg-hairline", className)}
			{...props}
		/>
	);
}

function CommandItem({ className, ...props }: ItemProps) {
	return (
		<Item
			data-slot="command-item"
			className={cn(
				"relative flex min-h-8 cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-body outline-none [&>svg:first-child]:size-4 [&>svg:first-child]:shrink-0 [&>svg:first-child]:text-text-3 select-none transition-colors duration-(--dur-instant) hover:bg-surface-3 data-[disabled=true]:pointer-events-none data-[disabled=true]:text-text-3 data-[highlighted]:bg-surface-3",
				className,
			)}
			{...props}
		/>
	);
}

export {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
};
