// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ChipAttrs,
	type ComposerDoc,
	type ComposerInline,
	chipText,
	type MessageEdit,
} from "@prismalens/contracts";
import type { AttachmentView } from "./investigation-events";

type MessageWords = Pick<
	MessageEdit,
	"text" | "attachments" | "quotes" | "references"
>;

/** A stored message as the box's document, and its files by the key of their chip. */
export interface MessageDoc {
	doc: ComposerDoc;
	uploads: ReadonlyMap<string, AttachmentView>;
}

/**
 * Files go where they sat in the text, a reference over the words it left there, and what has no
 * place of its own at the start.
 */
export function messageDoc(words: MessageWords): MessageDoc {
	const { text } = words;
	const uploads = new Map(words.attachments.map((a) => [a.id, a]));
	const lead: ChipAttrs[] = words.quotes.map((quote) => ({
		chip: "quote",
		quote,
		cut: false,
	}));
	const placed: { at: number; length: number; chip: ChipAttrs }[] = [];
	for (const ref of words.references) {
		const chip: ChipAttrs = { chip: "ref", ref };
		const said = chipText(chip);
		const at = text.indexOf(said);
		const free = !placed.some(
			(p) => at < p.at + p.length && p.at < at + said.length,
		);
		if (at >= 0 && free) placed.push({ at, length: said.length, chip });
		else lead.push(chip);
	}
	for (const a of words.attachments) {
		const chip: ChipAttrs = {
			chip: "file",
			key: a.id,
			id: a.id,
			name: a.name,
			type: a.mimeType,
			size: a.size,
		};
		const at = a.at;
		const inside = placed.some(
			(p) => at !== undefined && p.at < at && at < p.at + p.length,
		);
		if (at === undefined || at > text.length || inside) lead.push(chip);
		else placed.push({ at, length: 0, chip });
	}
	placed.sort((a, b) => a.at - b.at || a.length - b.length);

	const paragraphs: ComposerInline[][] = [
		lead.flatMap((attrs): ComposerInline[] => [
			{ type: "chip", attrs },
			{ type: "text", text: " " },
		]),
	];
	const write = (part: string) =>
		part.split("\n").forEach((line, i) => {
			if (i) paragraphs.push([]);
			if (line) paragraphs.at(-1)?.push({ type: "text", text: line });
		});
	let from = 0;
	for (const p of placed) {
		write(text.slice(from, p.at));
		paragraphs.at(-1)?.push({ type: "chip", attrs: p.chip });
		from = p.at + p.length;
	}
	write(text.slice(from));
	return {
		doc: {
			type: "doc",
			content: paragraphs.map((content) => ({
				type: "paragraph",
				...(content.length ? { content } : {}),
			})),
		},
		uploads,
	};
}
