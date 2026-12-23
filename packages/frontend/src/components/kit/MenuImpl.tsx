// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import * as DM from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import {
	type FocusEvent,
	type KeyboardEvent,
	type ReactNode,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { titleRowHeight } from "@/lib/desktop";
import { openedFrom } from "@/lib/return-focus";
import { cn } from "@/lib/utils";
import { admissionVersion, subscribeAdmission } from "./admission";
import { escapedHere, plainKey } from "./edges";
import { type Handoff, type Press, useHandoff } from "./Menu";
import {
	isMac,
	keyText,
	liveRow,
	type MenuEntry,
	orderEntries,
} from "./menu-entries";
import { FAMILY_CLASS, SURFACE } from "./Popover";

// The menus' Radix half: loaded after a page's first content, or on the first open (#1101 category 12).

const ITEM =
	"relative flex h-7 cursor-default items-center gap-2 rounded-control px-2 text-body outline-hidden select-none focus:bg-surface-3 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[danger]:text-danger";

function Items({
	entries,
	Item,
	Separator,
}: {
	entries: MenuEntry[];
	Item: typeof DM.Item;
	Separator: typeof DM.Separator;
}) {
	// A run that settles while the menu is open frees its row (menu-entries `liveRow`).
	useSyncExternalStore(subscribeAdmission, admissionVersion, admissionVersion);
	// Labels share one left edge: beside items with an icon, one without keeps its place.
	const icons = entries.some((e) => !("separator" in e) && e.icon);
	return orderEntries(entries).map((entry) => {
		if ("separator" in entry)
			return (
				<Separator key={entry.id} className="mx-1 my-1 h-px bg-hairline" />
			);
		const e = { ...entry, ...liveRow(entry) };
		const keys = e.keys ?? "";
		return (
			<Item
				key={e.id}
				className={ITEM}
				disabled={e.disabled}
				data-danger={e.danger || undefined}
				data-testid={`menu-${e.id}`}
				aria-keyshortcuts={
					keys
						? keys.replaceAll("Mod", isMac() ? "Meta" : "Control")
						: undefined
				}
				onSelect={e.onSelect}
			>
				{!e.icon && icons && <span aria-hidden className="size-3.5 shrink-0" />}
				{e.icon && (
					<e.icon
						aria-hidden
						className={cn(
							"size-3.5 shrink-0 stroke-[1.75]",
							e.danger ? "text-danger" : "text-text-3",
						)}
					/>
				)}
				<span className="min-w-0 flex-1 truncate">{e.label}</span>
				{e.disabled && e.why ? (
					<span
						className="min-w-0 max-w-[55%] shrink truncate text-meta text-text-3"
						data-testid={`menu-${e.id}-why`}
					>
						{e.why}
					</span>
				) : (
					keys && (
						<kbd
							aria-hidden
							className="shrink-0 font-sans text-meta text-text-3"
							data-testid={`menu-${e.id}-keys`}
						>
							{keyText(keys)}
						</kbd>
					)
				)}
				{e.checked && (
					<Check aria-label="On" className="size-3.5 shrink-0 text-text-2" />
				)}
			</Item>
		);
	});
}

export interface MenuProps {
	trigger: ReactNode;
	entries: MenuEntry[];
	label: string;
	side?: "top" | "bottom";
	align?: "start" | "end";
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}

/**
 * The APG menu keys Radix leaves out: a menu opened by a key lands on its first item, and Tab
 * closes it, then the browser tabs on from `home` (the trigger, or the object right-clicked).
 * Radix traps Tab in a menu, so its handler is skipped.
 */
function useMenuKeys(
	openedByKey: boolean,
	home: () => HTMLElement | null,
	close: () => void,
	entries: () => MenuEntry[],
) {
	const byKey = useRef(openedByKey);
	const tabbedOut = useRef(false);
	return {
		/** True once, for the close a Tab caused: focus has already moved on. */
		tabbed: () => {
			const was = tabbedOut.current;
			tabbedOut.current = false;
			return was;
		},
		props: {
			onFocus: (e: FocusEvent<HTMLDivElement>) => {
				if (!byKey.current || e.target !== e.currentTarget) return;
				byKey.current = false;
				e.currentTarget
					.querySelector<HTMLElement>("[role=menuitem]:not([data-disabled])")
					?.focus({ preventScroll: true });
			},
			onKeyDownCapture: (e: KeyboardEvent<HTMLDivElement>) => {
				if (escapedHere(e)) return close();
				// A key shown beside an entry runs it; Radix would jump to a label that starts with it.
				const at = plainKey(e, true) && e.key.length === 1
					? entries().find((x) => !("separator" in x) && x.keys?.toLowerCase() === e.key.toLowerCase())
					: undefined;
				const own = at && e.currentTarget.querySelector<HTMLElement>(`[data-testid="menu-${CSS.escape(at.id)}"]:not([data-disabled])`);
				if (own) {
					e.preventDefault();
					e.stopPropagation();
					return own.click();
				}
				if (e.key !== "Tab" || !plainKey(e, true)) return;
				e.stopPropagation();
				tabbedOut.current = true;
				home()?.focus({ preventScroll: true });
				close();
			},
		},
	};
}

/**
 * A closed menu stays mounted for its exit animation, and focus would stay on the chosen
 * item, so a key pressed then (Escape) went to the dying menu: focus leaves it at once.
 * An item that moved focus on purpose (a dialog it opened) keeps it.
 */
function leaveMenu(home: HTMLElement | null, menu: HTMLElement | null) {
	const at = document.activeElement;
	// Only this menu's own focus: another menu that just took it keeps it.
	if (home?.isConnected && at && menu?.contains(at))
		home.focus({ preventScroll: true });
}

/** The one menu: 220 px, opening down from its trigger unless `side` says up. */
export function Menu({
	trigger,
	entries,
	label,
	side = "bottom",
	align = "end",
	open,
	onOpenChange,
	defaultOpen,
	handoff,
}: MenuProps & {
	/** Pressed before this code arrived: it opens as it mounts. */
	defaultOpen?: Press;
	handoff?: Handoff;
}) {
	const [shown, setShown] = useState(!!defaultOpen);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const setOpen = (next: boolean) => {
		setShown(next);
		onOpenChange?.(next);
	};
	// Once it has closed, not when Radix asks: a menu its parent holds open keeps its focus.
	const isOpen = open ?? shown;
	// A reopen inside the exit animation reused the closing content, which never takes focus
	// again: each open mounts its own, as the kit popover does.
	const [opens, setOpens] = useState(0);
	const [seen, setSeen] = useState(isOpen);
	if (isOpen !== seen) {
		setSeen(isOpen);
		if (isOpen) setOpens(opens + 1);
	}
	const live = useRef(isOpen);
	live.current = isOpen;
	const wasOpen = useRef(isOpen);
	useLayoutEffect(() => {
		if (wasOpen.current && !isOpen)
			leaveMenu(triggerRef.current, contentRef.current);
		wasOpen.current = isOpen;
	}, [isOpen]);
	// Radix never saw a key pressed before this code arrived, so it would focus the menu.
	const keys = useMenuKeys(
		defaultOpen === "key",
		() => triggerRef.current,
		() => setOpen(false),
		() => entries,
	);
	useHandoff(handoff, triggerRef);
	return (
		<DM.Root open={isOpen} onOpenChange={setOpen} modal={false}>
			<DM.Trigger ref={triggerRef} asChild>
				{trigger}
			</DM.Trigger>
			<DM.Portal>
				<DM.Content
					key={opens}
					ref={(menu) => {
						contentRef.current = menu;
						openedFrom(menu, triggerRef.current);
					}}
					side={side}
					align={align}
					sideOffset={4}
					collisionPadding={{ top: titleRowHeight(), bottom: 8 }}
					aria-label={label}
					data-float="pop"
					data-escape="own"
					data-behaviour="menu"
					className={cn(SURFACE, FAMILY_CLASS.menu, "p-1")}
					{...keys.props}
					onCloseAutoFocus={(e) => {
						// The last open's content closing late moves nothing: the new one has focus.
						if (keys.tabbed() || live.current) e.preventDefault();
					}}
				>
					<Items entries={entries} Item={DM.Item} Separator={DM.Separator} />
				</DM.Content>
			</DM.Portal>
		</DM.Root>
	);
}

/**
 * The context menu, opened at a point: an open menu anchored on a zero-size span there.
 * No synthetic contextmenu is sent, so no ancestor's handler can swallow it (#1101 right-click).
 */
export function ContextMenuAt({
	at,
	entries,
	label,
	onClose,
}: {
	/** `byKey`: opened by Shift+F10 or the Menu key, so it lands on its first item. */
	at: { x: number; y: number; byKey?: boolean; byTouch?: boolean };
	entries: () => MenuEntry[];
	label: string;
	onClose: () => void;
}) {
	// Esc puts focus back where the menu was opened from, never on the page (#1101, right-click).
	const [back] = useState(() =>
		typeof document === "undefined" ? null : document.activeElement,
	);
	const pressed = useRef(false);
	const keys = useMenuKeys(
		!!at.byKey,
		() => (back instanceof HTMLElement && back.isConnected ? back : null),
		onClose,
		entries,
	);
	return (
		<DM.Root
			key={`${at.x},${at.y}`}
			open
			modal={false}
			onOpenChange={(open) => !open && onClose()}
		>
			{/* On the body: a contained or transformed row would move a fixed anchor off its point. */}
			{createPortal(
				<DM.Trigger asChild>
					<span
						aria-hidden
						style={{
							position: "fixed",
							left: Math.max(8, Math.min(at.x, window.innerWidth - 230)),
							top: at.y,
							width: 0,
							height: 0,
						}}
					/>
				</DM.Trigger>,
				document.body,
			)}
			<DM.Portal>
				<DM.Content
					ref={(menu) => openedFrom(menu, back)}
					side="right"
					align="start"
					sideOffset={0}
					collisionPadding={{ top: titleRowHeight(), bottom: 8, left: 8, right: 8 }}
					aria-label={label}
					data-float="pop"
					data-escape="own"
					data-behaviour="menu"
					className={cn(SURFACE, FAMILY_CLASS.menu, "p-1")}
					{...keys.props}
					// A long press opens the menu under the finger; lifting it there picks nothing.
					// Lifting it also focuses the row, which is not leaving the menu.
					onFocusOutside={(e) => at.byTouch && e.preventDefault()}
					onPointerDownCapture={() => { pressed.current = true; }}
					onPointerUpCapture={(e) => { if (!pressed.current && e.pointerType === "touch") { e.stopPropagation(); e.preventDefault(); } }}
					onClickCapture={(e) => { if (!pressed.current && e.detail > 0) { e.stopPropagation(); e.preventDefault(); } }}
					onCloseAutoFocus={(e) => {
						if (keys.tabbed()) return e.preventDefault();
						if (!(back instanceof HTMLElement) || !back.isConnected) return;
						e.preventDefault();
						// An item that moved focus on purpose (a fork's composer) keeps it.
						const now = document.activeElement;
						if (now && now !== document.body && !now.closest("[role=menu]"))
							return;
						back.focus({ preventScroll: true });
					}}
				>
					<Items entries={entries()} Item={DM.Item} Separator={DM.Separator} />
				</DM.Content>
			</DM.Portal>
		</DM.Root>
	);
}
