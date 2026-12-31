// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Root as MdastRoot } from "mdast";
import { parseMarkdown } from "@/lib/markdown-parse";

/** One top-level block of a reply, parsed on its own. */
export interface MarkdownBlock {
	/** Its place from the top, which holds while the text grows or a link in it resolves. */
	n: number;
	/** Where its first line starts in the text. */
	start: number;
	type: string;
	tree: MdastRoot;
}

export interface MarkdownBlocks {
	text: string;
	blocks: readonly MarkdownBlock[];
}

/** A link or footnote definition changes text far above it, so such a reply stays one piece. */
const DEFINITION = /^(?:[ \t]*(?:>|[-*+]|\d+[.)]))*[ \t]*\[[^\]\n]+\]:/m;

/**
 * The text's top-level blocks. Given the split of a shorter text it grew from, only the
 * open last block is parsed again (and a list above it, which a later item can still join);
 * every block before keeps its identity.
 */
export function splitBlocks(
	text: string,
	prev?: MarkdownBlocks,
	parse: (md: string) => MdastRoot = parseMarkdown,
): MarkdownBlocks {
	if (DEFINITION.test(text))
		return {
			text,
			blocks: [{ n: 0, start: 0, type: "whole", tree: parse(text) }],
		};
	let keep = 0;
	if (prev && text.startsWith(prev.text) && prev.blocks[0]?.type !== "whole") {
		keep = Math.max(prev.blocks.length - 1, 0);
		if (keep > 0 && prev.blocks[keep - 1]?.type === "list") keep -= 1;
	}
	const from = keep ? (prev?.blocks[keep]?.start ?? 0) : 0;
	const added = parse(text.slice(from)).children.map((node, i) => {
		const at = from + (node.position?.start.offset ?? 0);
		return {
			n: keep + i,
			// From the line's start, so an indented block reads the same next time.
			start: text.lastIndexOf("\n", at - 1) + 1,
			type: node.type,
			tree: { type: "root" as const, children: [node] },
		};
	});
	return { text, blocks: [...(prev?.blocks.slice(0, keep) ?? []), ...added] };
}
