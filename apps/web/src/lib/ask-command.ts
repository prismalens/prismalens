// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A long command's first and last lines. */
import { estimateLines } from "@/components/kit/Clamp";

/** A command of more lines than this, on the width it is drawn at, is cut in the middle. */
const WHOLE_LINES = 6;
const HEAD_LINES = 3;
const TAIL_LINES = 2;

/** How many lines a command is written in. */
export const lineCount = (text: string) => text.trim().split(/\r?\n/).length;

/** The first and last of a long command, for a line of `wide` characters; null when it fits whole. */
export function commandEnds(
	command: string,
	wide: number,
): { head: string; tail: string } | null {
	const text = command.trim();
	if (estimateLines(text, wide) <= WHOLE_LINES) return null;
	const lines = text.split(/\r?\n/);
	const from = (part: string, n: number) =>
		part.length > n * wide ? `${part.slice(0, n * wide)}…` : part;
	const to = (part: string, n: number) =>
		part.length > n * wide ? `…${part.slice(-n * wide)}` : part;
	if (lines.length === 1)
		return { head: from(text, HEAD_LINES), tail: to(text, TAIL_LINES) };
	const head = lines.length > HEAD_LINES + TAIL_LINES ? HEAD_LINES : 1;
	return {
		head: from(lines.slice(0, head).join("\n"), HEAD_LINES),
		tail: to(lines.slice(-TAIL_LINES).join("\n"), TAIL_LINES),
	};
}
