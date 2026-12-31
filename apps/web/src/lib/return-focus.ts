// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

const FOCUSABLE =
	'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** What a menu was opened from: its items are gone by the time a dialog they opened closes. */
const menuHome = new WeakMap<Element, Element>();
export function openedFrom(menu: Element | null, home: Element | null) {
	if (menu && home) menuHome.set(menu, home);
}

/** Where focus was when a dialog opened, and the controls after it, then before it, nearest first. */
export type FocusHome = readonly HTMLElement[];

export function focusHome(): FocusHome {
	if (typeof document === "undefined") return [];
	let at = document.activeElement;
	// A select's list names its trigger through `aria-controls`.
	const layer = at?.closest("[role=menu], [role=listbox]");
	if (layer)
		at =
			menuHome.get(layer) ??
			((layer.id &&
				document.querySelector(`[aria-controls="${CSS.escape(layer.id)}"]`)) ||
				at);
	if (!(at instanceof HTMLElement) || at === document.body) return [];
	const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE));
	const i = all.indexOf(at);
	return i < 0 ? [at] : [...all.slice(i), ...all.slice(0, i).reverse()];
}

const usable = (el: HTMLElement) =>
	el.isConnected &&
	!el.matches(":disabled") &&
	!el.closest("[inert], [hidden], [role=menu], [role=listbox]") &&
	el.checkVisibility?.() !== false;

/**
 * Focus goes back to the opener, or the next control still there. A list often re-reads just
 * after a removal and takes the opener with it, so the hold lasts until focus moves on.
 */
export function returnFocus(home: FocusHome): void {
	const to = home.find(usable);
	if (!to) return;
	to.focus({ preventScroll: true });
	const gone = new MutationObserver(() => {
		if (to.isConnected) return;
		gone.disconnect();
		if (document.activeElement === document.body) returnFocus(home);
	});
	gone.observe(document.body, { childList: true, subtree: true });
	// Removal can blur too: only a blur that left the control standing ends the hold.
	to.addEventListener(
		"blur",
		() => queueMicrotask(() => to.isConnected && gone.disconnect()),
		{ once: true },
	);
}
