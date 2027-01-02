// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { KeyboardEvent } from "react";

/**
 * The kit's only hand-written key code (#1335, KIT1-2): the edges between composites, each from
 * one composite's boundary to a named neighbour. Inside a composite, the UI SDK (virtual focus) or
 * Radix's roving group (DOM focus) owns the keys.
 */
export type Edge =
	| { from: "list"; key: "ArrowRight"; at: "caret-end"; to: "row-control" }
	| {
			from: "row-control";
			key: "ArrowLeft" | "ArrowUp" | "ArrowDown";
			to: "list";
	  }
	| { from: "search"; key: "ArrowLeft"; at: "caret-start"; to: "rail" }
	| { from: "search"; key: "ArrowDown" | "Enter"; to: "results" }
	| { from: "rail"; key: "ArrowRight"; to: "search" }
	| { from: "rail-last"; key: "ArrowDown"; to: "rail-action" }
	| { from: "rail-action"; key: "ArrowUp"; to: "rail-last" }
	| { from: "popup"; key: "Tab"; to: "after-trigger" };

/** A key an input method is composing with is its own; 229 is where `isComposing` is missing. */
export function composing(e: KeyboardEvent) {
	return e.nativeEvent.isComposing || e.keyCode === 229;
}

const claimed = new WeakSet<Event>();

/** A layer that handled Escape for itself (a tooltip over a row) claims it: the popup stays. */
export function claimEscape(e: Event): void {
	claimed.add(e);
}

/**
 * Escape pressed inside this layer, not in one portalled from it, and not claimed by a layer
 * over it. Radix gives Escape only to the newest layer (a toast, a menu opened since), so the
 * layer that holds focus closes itself.
 */
export function escapedHere(e: KeyboardEvent<HTMLElement>) {
	return (
		e.key === "Escape" &&
		!composing(e) &&
		!claimed.has(e.nativeEvent) &&
		e.currentTarget.contains(e.target as Node)
	);
}

/** Edges take bare keys only (Shift allowed for Tab): a modified arrow or a composing key is never an edge. */
export function plainKey(e: KeyboardEvent, allowShift = false) {
	if (composing(e)) return false;
	return !(e.altKey || e.ctrlKey || e.metaKey || (!allowShift && e.shiftKey));
}

/** Edge search → results: Down or Enter in a search field whose results take the real focus. */
export function intoResults(e: KeyboardEvent) {
	return plainKey(e) && (e.key === "ArrowDown" || e.key === "Enter");
}

/**
 * Where the caret sits in a text field the key came from; a non-field counts as both ends.
 * A selection is at neither end: the arrow collapses it first, as the field's own key does.
 */
export function caretAt(e: KeyboardEvent): { start: boolean; end: boolean } {
	const at = e.target;
	if (!(at instanceof HTMLInputElement)) return { start: true, end: true };
	const collapsed = at.selectionStart === at.selectionEnd;
	return {
		start: collapsed && at.selectionStart === 0,
		end: collapsed && at.selectionStart === at.value.length,
	};
}
