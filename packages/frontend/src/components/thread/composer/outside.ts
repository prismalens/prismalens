// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type ComposerDoc,
	type ComposerInline,
	docParts,
	docText,
	isEmptyDoc,
	textDoc,
} from "@prismalens/contracts";
import type { QuoteChip } from "./quote";

/** What a page adds to a message box: text after what it holds, or the start of an aside. */
export type OutsideAdd =
	{ kind: "text"; text: string } | { kind: "aside"; quote?: QuoteChip };
export type OutsideItem = OutsideAdd & { id: number };

/** Text added at the end of the document's last paragraph, each `\n` a line break. */
export function appendText(doc: ComposerDoc, text: string): ComposerDoc {
	const last = doc.content.at(-1);
	if (!last) return textDoc(text);
	const nodes = text
		.split("\n")
		.flatMap((line, i) => [
			...(i ? [{ type: "hardBreak" as const }] : []),
			...(line ? [{ type: "text" as const, text: line }] : []),
		]);
	return {
		...doc,
		content: [
			...doc.content.slice(0, -1),
			{ ...last, content: [...(last.content ?? []), ...nodes] },
		],
	};
}

/** The command the box already starts with, unless it is `/btw`. */
export function otherCommand(doc: ComposerDoc): string | null {
	const { command, text } = docParts(doc);
	const lead = command
		? `/${command.name}`
		: /^\/[\w:.-]+(?=\s|$)/.exec(text)?.[0];
	return lead && lead.toLowerCase() !== "/btw" ? lead : null;
}

/** The box with this added. Everything it held stays, and what it already holds is not repeated. */
export function addOutside(doc: ComposerDoc, add: OutsideAdd): ComposerDoc {
	if (add.kind === "text") {
		if (isEmptyDoc(doc)) return textDoc(add.text);
		const block = (t: string) => `\n\n${t.trim()}\n\n`;
		return block(docText(doc)).includes(block(add.text))
			? doc
			: appendText(doc, `\n\n${add.text}`);
	}
	const { text, quotes } = docParts(doc);
	let next = /^\/btw(\s|$)/i.test(text) ? doc : prepend(doc, "/btw ");
	const quote = add.quote;
	const has = quotes.some(
		(q) => JSON.stringify(q) === JSON.stringify(quote?.quote),
	);
	if (quote && !has)
		next = append(next, [
			{
				type: "chip",
				attrs: { chip: "quote", quote: quote.quote, cut: quote.cut },
			},
			{ type: "text", text: " " },
		]);
	return next;
}

/** The files alone, for a send that could not carry them. */
export function filesOnly(doc: ComposerDoc): ComposerDoc {
	const content = doc.content.flatMap((p) =>
		(p.content ?? []).flatMap((n): ComposerInline[] =>
			n.type === "chip" && n.attrs.chip === "file"
				? [n, { type: "text", text: " " }]
				: [],
		),
	);
	return { type: "doc", content: [{ type: "paragraph", content }] };
}

function prepend(doc: ComposerDoc, text: string): ComposerDoc {
	const [first, ...rest] = doc.content;
	return {
		...doc,
		content: [
			{
				type: "paragraph",
				content: [{ type: "text", text }, ...(first?.content ?? [])],
			},
			...rest,
		],
	};
}

function append(doc: ComposerDoc, nodes: ComposerInline[]): ComposerDoc {
	const last = doc.content.at(-1);
	return {
		...doc,
		content: [
			...doc.content.slice(0, -1),
			{ type: "paragraph", content: [...(last?.content ?? []), ...nodes] },
		],
	};
}
