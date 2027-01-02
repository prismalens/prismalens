// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The least height of a row in a menu or a list of options: 28 px at any width with a mouse,
 * 44 px under a finger. `!` beats tokens.css, which gives every narrow window 48 px.
 */
export const ROW_HEIGHT = "min-h-7! pointer-coarse:min-h-11!";

/** The row itself, without its highlight. */
export const ROW = `flex ${ROW_HEIGHT} cursor-default items-center gap-2 rounded-control px-2 py-1 text-body`;

/** The search field at the top of such a list. */
export const ROW_SEARCH =
	"h-8 min-h-0! w-full bg-transparent px-2 text-body text-text-1 outline-none placeholder:text-text-3 pointer-coarse:h-11";
