// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	MenuContent,
	MenuItem,
	Menu as MenuRoot,
	MenuSeparator,
	MenuSub,
	MenuSubContent,
	MenuSubTrigger,
	MenuTrigger,
} from "@/components/ui/menu";
import { admissionVersion, subscribeAdmission } from "@/lib/actions/admission";
import {
	liveRow,
	type MenuEntry,
	orderEntries,
} from "@/lib/actions/menu-entries";
import { titleRowHeight } from "@/lib/desktop";
import { escapedHere } from "@/lib/edges";
import { openedFrom } from "@/lib/return-focus";
import { type Handoff, type Press, useHandoff } from "./Menu";
import { ariaKeys, MenuRow } from "./MenuRow";

// The menus' list half, on the menu part: loaded after a page's first content, or on the first
// open (#1101 category 12).

/** A menu clears the desktop's title row, and the window's edge by 8 px. */
const clearance = () => Math.max(8, titleRowHeight());

/**
 * A Radix layer opened since (a toast, a popover) takes Escape for itself and marks it handled,
 * so the menu part never acts on it: the menu that holds focus closes itself.
 */
const taken = (e: KeyboardEvent<HTMLElement>) =>
	e.defaultPrevented && escapedHere(e);

function Items({ entries }: { entries: MenuEntry[] }) {
	// A run that settles while the menu is open frees its row (menu-entries `liveRow`).
	useSyncExternalStore(subscribeAdmission, admissionVersion, admissionVersion);
	return orderEntries(entries).map((entry) => {
		if ("separator" in entry) return <MenuSeparator key={entry.id} />;
		const e = { ...entry, ...liveRow(entry) };
		const testId = `menu-${e.id}`;
		if (e.items)
			return (
				<MenuSub key={e.id}>
					<MenuSubTrigger disabled={e.disabled} data-testid={testId}>
						<MenuRow entry={e} testId={testId} />
					</MenuSubTrigger>
					<MenuSubContent data-submenu collisionPadding={clearance()}>
						<Items entries={e.items} />
					</MenuSubContent>
				</MenuSub>
			);
		const says = e.disabled ? e.blocked : undefined;
		return (
			<MenuItem
				key={e.id}
				// A row that says why it is off can still be reached and pressed.
				disabled={e.disabled && !says}
				aria-disabled={says ? true : undefined}
				danger={e.danger}
				data-testid={testId}
				aria-keyshortcuts={e.disabled ? undefined : ariaKeys(e.keys)}
				closeOnSelect={!e.staysOpen}
				onSelect={says ?? e.onSelect}
			>
				<MenuRow entry={e} testId={testId} />
			</MenuItem>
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
	const setOpen = (next: boolean) => {
		setShown(next);
		onOpenChange?.(next);
	};
	useHandoff(handoff, triggerRef);
	return (
		<MenuRoot open={open ?? shown} onOpenChange={setOpen}>
			<MenuTrigger ref={triggerRef} render={trigger as ReactElement} />
			<MenuContent
				// A dialog an item opens returns focus to the trigger: the item is gone by then.
				ref={(menu) => openedFrom(menu, triggerRef.current)}
				side={side}
				align={align}
				openedBy={defaultOpen === "key" ? "key" : "press"}
				collisionPadding={clearance()}
				aria-label={label}
				data-escape="own"
				data-behaviour="menu"
				onKeyDownCapture={(e) => taken(e) && setOpen(false)}
			>
				<Items entries={entries} />
			</MenuContent>
		</MenuRoot>
	);
}

/** The context menu, opened at a point; it has no trigger, so it closes back to where focus was. */
export function ContextMenuAt({
	at,
	entries,
	label,
	onClose,
}: {
	/** `byKey`: opened by Shift+F10 or the Menu key, so it lands on its first item. */
	at: { x: number; y: number; byKey?: boolean };
	entries: () => MenuEntry[];
	label: string;
	onClose: () => void;
}) {
	// Esc puts focus back where the menu was opened from, never on the page (#1101, right-click).
	const [back] = useState(() =>
		typeof document === "undefined" ? null : document.activeElement,
	);
	const home = useRef(back instanceof HTMLElement ? back : null);
	return (
		<MenuRoot
			key={`${at.x},${at.y}`}
			open
			onOpenChange={(open) => !open && onClose()}
		>
			<MenuContent
				ref={(menu) => openedFrom(menu, back)}
				at={at}
				openedBy={at.byKey ? "key" : "press"}
				finalFocus={home}
				side="bottom"
				align="start"
				sideOffset={0}
				collisionPadding={clearance()}
				aria-label={label}
				data-escape="own"
				data-behaviour="menu"
				onKeyDownCapture={(e) => taken(e) && onClose()}
			>
				<Items entries={entries()} />
			</MenuContent>
		</MenuRoot>
	);
}
