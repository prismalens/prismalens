// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The box of every agent, project and code host mark, by where it stands (GUIDELINES rule 25).
 * Artwork of any shape fits whole inside it.
 */
export const MARK_SIZE = {
	/** 14 px: list rows, menus and the message box. */
	row: "size-3.5",
	/** 16 px: rows on a page. */
	page: "size-4",
	/** 20 px: Settings lists and page titles. */
	title: "size-5",
} as const;

export type MarkSize = keyof typeof MARK_SIZE;

/** The corner and the letter of a mark drawn as letters: part of the mark, so under the 12 px text floor. */
export const PROJECT_LETTER: Record<MarkSize, string> = {
	row: "rounded-[4px] text-[9px]",
	page: "rounded-[4px] text-[10px]",
	title: "rounded-[5px] text-[11px]",
};
/** An agent's tile holds two letters, so they are smaller. */
export const AGENT_LETTERS: Record<MarkSize, string> = {
	row: "rounded-[4px] text-[9px]",
	page: "rounded-[4px] text-[9px]",
	title: "rounded-[5px] text-[10px]",
};
