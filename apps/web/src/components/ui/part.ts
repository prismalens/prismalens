// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type * as React from "react";

// What every part in this folder shares. A part's props are the app's own: its element's DOM
// props and the extras it names, never the behaviour library's types.

/** `render` draws a part as another element, which takes the part's props: `<MenuTrigger render={<Button />}>`. */
export interface Rendered {
	render?: React.ReactElement;
}

/** Where a popup sits against what it hangs from; it flips when that side has no room. */
export interface Placed {
	side?: "top" | "right" | "bottom" | "left";
	align?: "start" | "center" | "end";
	/** The gap between the two, in pixels. */
	sideOffset?: number;
	/** The room kept from the window's edges, in pixels. */
	collisionPadding?: number;
}

/** What a part that opens and closes takes. Pass `open` to control it. */
export interface Openable {
	open?: boolean;
	defaultOpen?: boolean;
	onOpenChange?: (open: boolean) => void;
	children?: React.ReactNode;
}

/**
 * A popup on the shared floating surface, no taller than the room beside its anchor.
 * `styles/motion.css` scales it from the corner Radix names; the UI SDK names the same corner.
 */
export const POPUP =
	"floating max-h-(--available-height) overflow-y-auto rounded-pool text-text-1 outline-none [--radix-popper-transform-origin:var(--transform-origin)]";

/** `data-state` is what `styles/motion.css` keys a floating layer's enter and exit on. */
export const floatState = (open: boolean) => (open ? "open" : "closed");
