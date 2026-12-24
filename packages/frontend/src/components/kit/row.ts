// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The height of a row in anything that pops out: a menu, a picker, the panel's lists. 28 px at
 * any width with a mouse, 44 px under a finger, in place of the app's 48 px minimum.
 */
export const ROW_HEIGHT = "h-7 min-h-0! pointer-coarse:h-11";

/** The row itself, without its highlight. */
export const ROW = `flex ${ROW_HEIGHT} cursor-default items-center gap-2 rounded-control px-2 text-body`;

/** The search field at the top of such a list; a hairline under it parts it from the rows. */
export const ROW_SEARCH =
	"h-8 min-h-0! w-full bg-transparent px-2 text-body text-text-1 outline-none placeholder:text-text-3 pointer-coarse:h-11";
