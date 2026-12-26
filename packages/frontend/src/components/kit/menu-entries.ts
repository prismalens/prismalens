// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { isPending } from "./admission";

/** What the page that draws a surface's menu adds to one of its rows. */
export interface RowDress {
	label?: string;
	/** Its live state as a mark and a count. */
	note?: ReactNode;
	/** Set, the row is listed though its action cannot run here, and says this. */
	why?: string;
	/** Pressing the row while `why` holds: it says what to do about it. */
	blocked?: () => void;
	/** Runs in place of the action, when this page has its own way to do it. */
	run?: () => void;
}

/** A menu row is an icon and a verb, nothing under it (pattern sheet §0.3). */
export type MenuEntry =
	| {
			id: string;
			label: string;
			icon?: LucideIcon;
			/** A logo in the icon's place. */
			mark?: ReactNode;
			/** The row opens these beside it and runs nothing itself. */
			items?: MenuEntry[];
			onSelect: () => void;
			danger?: boolean;
			disabled?: boolean;
			/** Its action is already running on this object: the row is off until it settles. */
			pending?: boolean;
			/** The admission key a row reads live while its menu is open; then `idle` is its state between runs. */
			pendingKey?: string;
			idle?: { disabled: boolean; why?: string };
			/** Why a disabled entry can't run now, shown at the row's end (#1101 bar 20.3). */
			why?: string;
			/** Pressed while disabled: says why at length. Without it a disabled row cannot be pressed. */
			blocked?: () => void;
			/** A choice that is on: a tick at the row's end. */
			checked?: boolean;
			/** Its live state as a mark and a count, before its keys. */
			note?: ReactNode;
			/** The entry's binding from the shortcut registry (`bindingOf(id)`), shown at the row's end. */
			keys?: string;
	  }
	| { id: string; separator: true };

/** A menu row that runs something: every entry but a separator. */
export type MenuItemEntry = Exclude<MenuEntry, { separator: true }>;

/**
 * One order for every menu: destructive entries last behind one separator,
 * and no leading, trailing or doubled separators.
 */
export function orderEntries(entries: readonly MenuEntry[]): MenuEntry[] {
	const danger = (e: MenuEntry) => !("separator" in e) && !!e.danger;
	const clean = (list: readonly MenuEntry[]) => {
		const out: MenuEntry[] = [];
		for (const e of list) {
			const last = out.at(-1);
			if ("separator" in e && (!last || "separator" in last)) continue;
			out.push(e);
		}
		while (out.length && "separator" in (out.at(-1) as MenuEntry)) out.pop();
		return out;
	};
	const nonDanger = clean(entries.filter((e) => !danger(e)));
	const dangerEntries = entries.filter(danger);
	if (!dangerEntries.length) return nonDanger;
	if (!nonDanger.length) return dangerEntries;
	return [
		...nonDanger,
		{ id: "sep-danger", separator: true },
		...dangerEntries,
	];
}

/** The entries a palette lists for an object: its menu rows without separators, a submenu's under its name. */
export function commandEntries(entries: readonly MenuEntry[]): MenuItemEntry[] {
	return orderEntries(entries).flatMap((e) => {
		if ("separator" in e) return [];
		if (!e.items) return [e];
		return commandEntries(e.items).map((i) => ({
			...i,
			label: `${e.label} ${i.label}`,
		}));
	});
}

export const isMac = () =>
	typeof navigator !== "undefined" &&
	/Mac|iPhone|iPad/.test(navigator.platform);

/** A binding as the user's keyboard names it: Mod is Cmd on a Mac, Ctrl elsewhere. */
export const keyText = (keys: string) =>
	keys.replaceAll("Mod", isMac() ? "Cmd" : "Ctrl");

/** Shift+F10 or the Menu key, the keyboard's right-click. */
export const isMenuKey = (e: { key: string; shiftKey: boolean }) =>
	e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");

/** True when the user has text selected inside `el`: the browser's Copy menu wins there. */
export function selectedWithin(el: Element): boolean {
	const sel = typeof window === "undefined" ? null : window.getSelection();
	if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
	return sel.getRangeAt(0).intersectsNode(el);
}

/**
 * A row's state now: a menu or palette left open while its action ran frees the row when the
 * run settles. Its renderer subscribes to admission so this is read again then.
 */
export function liveRow(e: MenuItemEntry): {
	disabled: boolean;
	why?: string;
	pending: boolean;
} {
	if (!e.pendingKey || !e.idle)
		return { disabled: !!e.disabled, why: e.why, pending: !!e.pending };
	const pending = isPending(e.pendingKey);
	return pending
		? { disabled: true, why: "Running", pending }
		: { ...e.idle, pending };
}
