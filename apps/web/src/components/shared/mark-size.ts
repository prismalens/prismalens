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

/** A project's own sign may stand larger (rule 25): its box, and the letter, icon or emoji in it. */
export const LARGE_SIGN = {
	/** 32 px: the rows to import. */
	import: {
		box: "size-8 rounded-control text-body",
		icon: "size-4.5",
		emoji: "text-[20px]",
	},
	/** 36 px: the list of projects and the one being added. */
	list: {
		box: "size-9 rounded-[9px] text-title",
		icon: "size-5",
		emoji: "text-[22px]",
	},
	/** 48 px: its page's title, 32 on a phone. */
	head: {
		box: "size-12 rounded-[12px] text-[22px] max-md:size-8 max-md:rounded-control max-md:text-title",
		icon: "size-6 max-md:size-4.5",
		emoji: "text-[30px] max-md:text-[20px]",
	},
} as const;

export type SignSize = MarkSize | keyof typeof LARGE_SIGN;

/** The corner and the letter of a mark drawn as letters: part of the mark, so under the 12 px text floor. */
export const PROJECT_LETTER: Record<MarkSize, string> = {
	row: "rounded-[4px] text-[9px]",
	page: "rounded-[4px] text-[10px]",
	title: "rounded-[5px] text-[11px]",
};
const signOf = (size: MarkSize, icon: string, emoji: string) => ({
	box: `${MARK_SIZE[size]} ${PROJECT_LETTER[size]}`,
	icon,
	emoji,
});
/** A project's tile by size: its box and letter, and a chosen icon or emoji on it. */
export const SIGN_SIZE: Record<
	SignSize,
	{ box: string; icon: string; emoji: string }
> = {
	row: signOf("row", "size-2.5", "text-[10px]"),
	page: signOf("page", "size-3", "text-[11px]"),
	title: signOf("title", "size-3.5", "text-[13px]"),
	...LARGE_SIGN,
};
/** An agent's tile holds two letters, so they are smaller. */
export const AGENT_LETTERS: Record<MarkSize, string> = {
	row: "rounded-[4px] text-[9px]",
	page: "rounded-[4px] text-[9px]",
	title: "rounded-[5px] text-[10px]",
};
