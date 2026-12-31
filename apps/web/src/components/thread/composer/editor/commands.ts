// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChipAttrs, ComposerDoc } from "@prismalens/wire";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
	type EditorState,
	NodeSelection,
	Selection,
	TextSelection,
	type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { type ActiveTrigger, activeTrigger } from "../trigger";
import { chipAttrs, DISCRETE } from "./extensions";

/** A chip reads as one space to the trigger rules, so `@` right after a chip opens the menu. */
const CHIP_CHAR = " ";

/**
 * The caret at the end, focused now. Tiptap's `focus` waits a frame, so a press in that frame
 * lost its focus to the box; a caller that checks where focus is first needs it now.
 */
export function focusEnd(view: EditorView): void {
	view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
	view.focus();
}

/** The trigger at the caret, with its range in document positions. */
export interface DocTrigger extends ActiveTrigger {
	from: number;
	to: number;
}

export function triggerAt(state: EditorState): DocTrigger | null {
	const { selection } = state;
	if (!selection.empty) return null;
	const $at = selection.$from;
	if (!$at.parent.isTextblock) return null;
	const before = $at.parent.textBetween(
		0,
		$at.parentOffset,
		undefined,
		CHIP_CHAR,
	);
	const t = activeTrigger(before, before.length);
	if (!t) return null;
	const base = $at.start();
	return { ...t, from: base + t.start, to: base + t.end };
}

export const chipNode = (state: EditorState, attrs: ChipAttrs) =>
	state.schema.nodes.chip?.create(attrs) as PMNode;

/**
 * A menu pick (#1101 category 7 row 3): the typed `@sam` is replaced by the chip in
 * one transaction that starts its own undo step, so undo brings back the text and caret.
 */
export function pickInto(
	view: EditorView,
	t: Pick<DocTrigger, "from" | "to">,
	attrs: ChipAttrs | null,
) {
	const { state } = view;
	const tr = closeHistory(state.tr);
	tr.setMeta(DISCRETE, true);
	if (attrs) {
		const node = chipNode(state, attrs);
		tr.replaceWith(t.from, t.to, [node, state.schema.text(" ")]);
		tr.setSelection(TextSelection.create(tr.doc, t.from + node.nodeSize + 1));
	} else tr.delete(t.from, t.to);
	view.dispatch(tr.scrollIntoView());
}

/** Puts chips at the caret, each followed by a space; one undo step. */
export function insertChips(view: EditorView, list: ChipAttrs[], at?: number) {
	if (!list.length) return;
	const { state } = view;
	const tr = closeHistory(state.tr);
	tr.setMeta(DISCRETE, true);
	let pos = at ?? state.selection.from;
	if (at === undefined && !state.selection.empty) {
		tr.deleteSelection();
		pos = tr.selection.from;
	}
	for (const a of list) {
		const nodes = [chipNode(state, a), state.schema.text(" ")];
		tr.insert(pos, nodes);
		pos += nodes[0].nodeSize + 1;
	}
	tr.setSelection(TextSelection.create(tr.doc, pos));
	view.dispatch(tr.scrollIntoView());
}

/** The chip a NodeSelection holds, with its position. */
export function selectedChip(
	state: EditorState,
): { pos: number; node: PMNode; attrs: ChipAttrs } | null {
	const sel = state.selection;
	if (!(sel instanceof NodeSelection) || sel.node.type.name !== "chip")
		return null;
	const attrs = chipAttrs(sel.node.attrs);
	return attrs ? { pos: sel.from, node: sel.node, attrs } : null;
}

/**
 * Backspace and Delete next to a chip (#1101 category 7 rows 1-2): the first press
 * selects it, the second deletes it as its own undo step; a pasted link's chip turns
 * back into its URL. Returns false when the key is not about a chip.
 */
export function chipDeleteKey(
	view: EditorView,
	key: "Backspace" | "Delete",
): boolean {
	const { state } = view;
	const chosen = selectedChip(state);
	if (chosen) {
		const tr = closeHistory(state.tr);
		tr.setMeta(DISCRETE, true);
		const { pos, node, attrs } = chosen;
		if (attrs.chip === "ref" && attrs.url) {
			tr.replaceWith(pos, pos + node.nodeSize, state.schema.text(attrs.url));
			tr.setSelection(TextSelection.create(tr.doc, pos + attrs.url.length));
		} else tr.delete(pos, pos + node.nodeSize);
		view.dispatch(tr.scrollIntoView());
		return true;
	}
	if (!state.selection.empty) return false;
	const $at = state.doc.resolve(domCaret(view) ?? state.selection.from);
	// The space a pick leaves at a line's end goes with the first press, so two presses delete the chip.
	const lastSpace =
		key === "Backspace" &&
		$at.parentOffset === $at.parent.content.size &&
		$at.nodeBefore?.text === " " &&
		state.doc.resolve($at.pos - 1).nodeBefore;
	if (lastSpace && lastSpace.type.name === "chip") {
		const tr = state.tr.delete($at.pos - 1, $at.pos);
		tr.setSelection(
			NodeSelection.create(tr.doc, $at.pos - 1 - lastSpace.nodeSize),
		);
		view.dispatch(tr);
		return true;
	}
	const next = key === "Backspace" ? $at.nodeBefore : $at.nodeAfter;
	if (next?.type.name !== "chip") return false;
	const pos = key === "Backspace" ? $at.pos - next.nodeSize : $at.pos;
	view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
	return true;
}

/**
 * The caret where the page shows it: fast keys can arrive before the editor has read the
 * last arrow's move, and a chip key must act on the place the user sees (#1101 7 row 2).
 */
function domCaret(view: EditorView): number | null {
	const sel = view.dom.ownerDocument.getSelection();
	if (!sel?.isCollapsed || !sel.focusNode || !view.dom.contains(sel.focusNode))
		return null;
	try {
		return view.posAtDOM(sel.focusNode, sel.focusOffset);
	} catch {
		return null;
	}
}

/** Replaces one chip, found by a predicate, with plain text or other content; one undo step. */
export function replaceChip(
	view: EditorView,
	match: (a: ChipAttrs) => boolean,
	make: (state: EditorState) => PMNode | PMNode[] | null,
	history = true,
): boolean {
	const { state } = view;
	let found: { pos: number; size: number } | null = null;
	state.doc.descendants((node, pos) => {
		if (found) return false;
		if (node.type.name !== "chip") return true;
		const a = chipAttrs(node.attrs);
		if (a && match(a)) found = { pos, size: node.nodeSize };
		return false;
	});
	if (!found) return false;
	const { pos, size } = found as { pos: number; size: number };
	const tr = state.tr;
	if (history) closeHistory(tr).setMeta(DISCRETE, true);
	else tr.setMeta("addToHistory", false);
	const made = make(state);
	if (made) tr.replaceWith(pos, pos + size, made);
	else {
		// A removed chip takes the space that was inserted after it.
		const after = state.doc.textBetween(
			pos + size,
			Math.min(pos + size + 1, state.doc.content.size),
		);
		tr.delete(pos, pos + size + (after === " " ? 1 : 0));
	}
	view.dispatch(tr);
	return true;
}

/** A message on its way: where its words end in the box, and whether they were changed since. */
export interface Outgoing {
	doc: ComposerDoc;
	end: number;
	edited: boolean;
}

/** Keeps `out` true to the box through one change; only what is added after its words leaves it unedited. */
export function followSent(out: Outgoing, tr: Transaction): void {
	let from = Number.POSITIVE_INFINITY;
	for (const map of tr.mapping.maps)
		map.forEach((start) => {
			from = Math.min(from, start);
		});
	if (from >= out.end) return;
	// Our own changes stay out of the undo history: a chip updated in place, or the whole box set.
	const ours = tr.getMeta("addToHistory") === false;
	if (ours && from > 0) out.end = tr.mapping.map(out.end, -1);
	else if (!ours) out.edited = true;
	else {
		const differs = tr.before.content.findDiffStart(tr.doc.content);
		if (differs !== null && differs < out.end) out.edited = true;
	}
}

/** Takes a sent message's words off the document's start; false, with nothing changed, once they were edited. */
export function dropSent(view: EditorView, { end, edited }: Outgoing): boolean {
	const { tr } = view.state;
	if (edited || end <= 1) return false;
	tr.delete(1, end);
	// What joined the new words to the sent ones goes too: a space, then an empty line.
	const joint = tr.doc.firstChild?.firstChild;
	const spaces = /^ */.exec(joint?.text ?? "")?.[0].length ?? 0;
	if (spaces) tr.delete(1, 1 + spaces);
	while (tr.doc.firstChild?.firstChild?.type.name === "hardBreak")
		tr.delete(1, 2);
	const first = tr.doc.firstChild;
	if (tr.doc.childCount > 1 && first?.content.size === 0)
		tr.delete(0, first.nodeSize);
	view.dispatch(tr.setMeta("addToHistory", false));
	return true;
}

/** The first occurrence of `text` in the document, as a range. */
export function findText(
	doc: PMNode,
	text: string,
): { from: number; to: number } | null {
	let hit: { from: number; to: number } | null = null;
	doc.descendants((node, pos) => {
		if (hit) return false;
		if (!node.isText || !node.text) return true;
		const i = node.text.indexOf(text);
		if (i >= 0) hit = { from: pos + i, to: pos + i + text.length };
		return false;
	});
	return hit;
}

/**
 * Home and End (#1101 category 7 row 6): to the start or end of the logical line, a
 * paragraph or the span between line breaks. Native caret movement stops at a chip
 * that leads a line, so the editor moves the caret itself; Shift extends.
 */
export function lineEdge(
	view: EditorView,
	edge: "start" | "end",
	extend: boolean,
): boolean {
	const { state } = view;
	const sel = state.selection;
	const $head = state.doc.resolve(sel.head);
	const block = $head.parent;
	if (!block.isTextblock) return false;
	const base = $head.start();
	let from = 0;
	let to = block.content.size;
	block.forEach((child, offset) => {
		if (child.type.name !== "hardBreak") return;
		if (offset < $head.parentOffset) from = offset + 1;
		else if (to === block.content.size) to = offset;
	});
	const target = base + (edge === "start" ? from : to);
	const anchor = extend ? sel.anchor : target;
	view.dispatch(
		state.tr
			.setSelection(TextSelection.create(state.doc, anchor, target))
			.scrollIntoView(),
	);
	return true;
}

/** Sets attributes on the file chip with `key`, outside the undo history (an upload landed). */
export function patchFileChip(
	view: EditorView,
	key: string,
	patch: Record<string, unknown>,
): boolean {
	const { state } = view;
	let at: number | null = null;
	state.doc.descendants((node, pos) => {
		if (at !== null) return false;
		if (node.type.name !== "chip") return true;
		if (node.attrs.chip === "file" && node.attrs.key === key) at = pos;
		return false;
	});
	if (at === null) return false;
	const node = state.doc.nodeAt(at);
	if (!node) return false;
	view.dispatch(
		state.tr
			.setNodeMarkup(at, undefined, { ...node.attrs, ...patch })
			.setMeta("addToHistory", false),
	);
	return true;
}
