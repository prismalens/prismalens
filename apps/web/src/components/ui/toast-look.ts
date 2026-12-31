// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Floating, bottom-right: a state bar and one line (look ruling §2). The bar, by `data-type`,
 * says how it went; the words never turn red.
 */
export const TOAST =
	"group pointer-events-auto relative ml-auto flex min-h-9 w-fit max-w-full select-none items-center gap-2.5 rounded-surface py-2 pr-8 pl-3 touch:pr-14 floating text-text-1 translate-x-(--toast-swipe-x,0px) translate-y-(--toast-swipe-y,0px) before:h-3 before:w-[3px] before:shrink-0 before:rounded-full data-[type=error]:before:bg-danger data-[type=info]:before:bg-text-3 data-[type=success]:before:bg-ok";
export const TOAST_TITLE = "text-body font-medium [overflow-wrap:anywhere]";
export const TOAST_TEXT = "text-body text-text-2 [overflow-wrap:anywhere]";
