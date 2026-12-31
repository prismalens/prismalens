// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

export const APPLICATION_SELECTOR = "[role=application]";

/**
 * A key an input method is composing with is its own; 229 is where `isComposing` is missing.
 * A dead key reports 229 too, and its chords (Ctrl+`) still count.
 */
export const imeKey = (e: KeyboardEvent): boolean =>
	e.isComposing || (e.keyCode === 229 && e.key !== "Dead");

/**
 * The element takes the user's keys itself: a field, an editor, or an ARIA
 * `application` such as the Browser pane's page (#1411). Shortcuts and type to
 * compose leave a plain key there.
 */
export function takesKeys(target: EventTarget | Element | null): boolean {
	const el = target as HTMLElement | null;
	if (!el || typeof el.tagName !== "string") return false;
	const tag = el.tagName;
	return (
		tag === "INPUT" ||
		tag === "TEXTAREA" ||
		tag === "SELECT" ||
		!!el.isContentEditable ||
		!!el.closest?.(APPLICATION_SELECTOR)
	);
}
