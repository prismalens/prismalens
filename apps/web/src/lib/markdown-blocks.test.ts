// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { type MarkdownBlocks, splitBlocks } from "@/lib/markdown-blocks";
import { parseMarkdown } from "@/lib/markdown-parse";

const DOC = [
	"# Title",
	"A paragraph\nover two lines.",
	"- one\n- two",
	"2 is a number, then a list item:",
	"1. a",
	"2. b",
	"```ts\nconst a = 1;\n\nconst b = 2;\n```",
	"    indented\n\n    more",
	"| a | b |\n| - | - |\n| 1 | 2 |",
	"Setext\n---",
].join("\n\n");

const shape = (s: MarkdownBlocks) =>
	s.blocks.map((b) => [
		b.type,
		b.start,
		// Positions are of the slice parsed; all else must match.
		JSON.stringify(b.tree, (k, v) => (k === "position" ? undefined : v)),
	]);

it("splits a text grown one character at a time the same as parsing it whole", () => {
	const texts = Array.from(DOC, (_, i) => DOC.slice(0, i + 1));
	let last: MarkdownBlocks | undefined;
	const grown = texts.map((text) => {
		last = splitBlocks(text, last);
		return shape(last);
	});
	expect(grown).toEqual(texts.map((text) => shape(splitBlocks(text))));
});

it("parses only the open last block as the text grows, and keeps the blocks before", () => {
	const first = splitBlocks("One.\n\nTwo.\n\nThr");
	const parse = vi.fn(parseMarkdown);
	const next = splitBlocks("One.\n\nTwo.\n\nThree.", first, parse);
	expect(parse.mock.calls).toEqual([["Three."]]);
	expect(next.blocks).toHaveLength(3);
	expect(next.blocks[0]).toBe(first.blocks[0]);
	expect(next.blocks[1]).toBe(first.blocks[1]);
});

it("parses a list again while a later item can still join it", () => {
	const first = splitBlocks("Intro.\n\n1. a\n\n2");
	const parse = vi.fn(parseMarkdown);
	const next = splitBlocks("Intro.\n\n1. a\n\n2. b", first, parse);
	expect(parse.mock.calls).toEqual([["1. a\n\n2. b"]]);
	expect(next.blocks.map((b) => b.type)).toEqual(["paragraph", "list"]);
});

it("keeps a text with a definition in one piece", () => {
	const split = splitBlocks("See [it][1].\n\n[1]: https://example.com");
	expect(split.blocks.map((b) => b.type)).toEqual(["whole"]);
});

it("parses a replaced text from the start", () => {
	const first = splitBlocks("One.\n\nTwo.");
	const parse = vi.fn(parseMarkdown);
	splitBlocks("Uno.\n\nTwo.", first, parse);
	expect(parse.mock.calls).toEqual([["Uno.\n\nTwo."]]);
});
