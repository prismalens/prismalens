// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How long a new block of reply text takes to fade in (`.reply-fade`, styles/motion.css). */
export const REPLY_FADE_MS = 600;

/** When each block of a reply was first drawn; 0 for one that was already there. */
const born = new Map<string, number[]>();

/**
 * Records a reply's blocks as they appear. It outlives the row, so a row scrolled back
 * into view or a thread opened again never fades a block a second time.
 */
export function blockBirths(
	key: string,
	count: number,
	fresh: boolean,
	now: number,
): readonly number[] {
	const list = born.get(key) ?? [];
	// Blocks that merged give up their places, so later text is new again.
	list.length = Math.min(list.length, count);
	while (list.length < count) list.push(fresh ? now : 0);
	born.set(key, list);
	return list;
}

/** The animation delay that picks a block's fade up where it is, or null once it is over. */
export function fadeDelay(birth: number, now: number): number | null {
	const age = now - birth;
	return birth && age < REPLY_FADE_MS ? -Math.max(age, 0) : null;
}
