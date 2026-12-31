// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { LIVE_TEXT_MAX_CHARS } from "@prismalens/wire/schemas";

/** The shortest wait between two releases of one lane's text. */
export const LIVE_TEXT_GAP_MS = 400;
/** A lane that got no chunk for this long releases what it holds, block boundary or not. */
export const LIVE_TEXT_IDLE_MS = 800;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;

/**
 * How much of `text` ends at a Markdown block boundary: after a blank line, after a closed
 * code fence, or before a list item. Only whole lines count, and nothing inside an open fence.
 */
export function settledLength(text: string): number {
	let settled = 0;
	let fence: { mark: string; size: number } | null = null;
	let at = 0;
	while (at < text.length) {
		const end = text.indexOf("\n", at);
		if (end === -1) break;
		const line = text.slice(at, end);
		const next = end + 1;
		const mark = FENCE.exec(line)?.[1];
		if (fence) {
			if (
				mark?.[0] === fence.mark &&
				mark.length >= fence.size &&
				line.trim() === mark
			) {
				fence = null;
				settled = next;
			}
		} else if (mark) {
			fence = { mark: mark[0] as string, size: mark.length };
		} else if (line.trim() === "") {
			settled = next;
		} else if (LIST_ITEM.test(line) && at > settled) {
			settled = at;
		}
		at = next;
	}
	return settled;
}

export interface LiveTextPace {
	/** The lane's whole text so far. */
	text: string;
	/** How much of it the last release covered. */
	sent: number;
	lastSentAt: number | null;
	lastChunkAt: number;
}

/**
 * What a lane may release at `now`: `release` is the length of `text` to show, null when
 * nothing new may go; `wakeAt` is when to ask again without a new chunk, null when never.
 * Past LIVE_TEXT_MAX_CHARS a lane stops at the last block boundary under the cap.
 */
export function paceLiveText(
	s: LiveTextPace,
	now: number,
): { release: number | null; wakeAt: number | null } {
	const capped = s.text.length > LIVE_TEXT_MAX_CHARS;
	const text = capped ? s.text.slice(0, LIVE_TEXT_MAX_CHARS) : s.text;
	if (text.length <= s.sent) return { release: null, wakeAt: null };
	if (s.lastSentAt !== null && now - s.lastSentAt < LIVE_TEXT_GAP_MS)
		return { release: null, wakeAt: s.lastSentAt + LIVE_TEXT_GAP_MS };
	const idle = now - s.lastChunkAt >= LIVE_TEXT_IDLE_MS;
	const target = idle && !capped ? text.length : settledLength(text);
	const idleAt = idle ? null : s.lastChunkAt + LIVE_TEXT_IDLE_MS;
	if (target <= s.sent) return { release: null, wakeAt: idleAt };
	return { release: target, wakeAt: target < text.length ? idleAt : null };
}
