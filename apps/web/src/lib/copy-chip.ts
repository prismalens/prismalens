// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * What a copy from the transcript carries so the message box can make it a chip again:
 * the composer reads its own `span[data-chip]`; any other app gets the words.
 */
import {
	type ChipAttrs,
	chipText,
	type LinkTarget,
	type ReferenceRef,
} from "@prismalens/wire";

/** The attribute the composer reads a chip from. */
export const chipData = (attrs: ChipAttrs) => ({
	"data-chip": JSON.stringify(attrs),
});

const ref = (kind: ReferenceRef["kind"], id: string, label: string) =>
	chipData({ chip: "ref", ref: { kind, id, label: label.slice(0, 200) } });

/** A resolved link as a chip; null for one the box has no chip for, which copies as a link. */
export function linkChipData(
	target: LinkTarget,
	threadId?: string,
): { "data-chip": string } | null {
	if (target.type === "thread")
		return ref("thread", target.id, target.title ?? "Thread");
	if (target.type === "file") return ref("file", target.path, target.path);
	if (target.type === "artifact" && threadId)
		return ref(
			"artifact",
			`${threadId}/${target.key ?? target.id}`,
			target.title,
		);
	if (target.type === "pull_request" && target.pullRequest.repositoryId) {
		const { repositoryId, number, title } = target.pullRequest;
		return ref(
			"pull_request",
			`${repositoryId}:pull_request:${number}`,
			`#${number}${title ? ` ${title}` : ""}`,
		);
	}
	return null;
}

/** A sent file, by its stored id. */
export const fileChipData = (f: { id: string; name: string }) =>
	ref("attachment", f.id, f.name || "File");

/** Whether a selection takes all of a chip's words; one cut short stands for nothing. */
function chipWhole(range: Range, chip: Element): boolean {
	const taken = range.cloneRange();
	const all = document.createRange();
	all.selectNodeContents(chip);
	if (taken.compareBoundaryPoints(Range.START_TO_START, all) < 0)
		taken.setStart(all.startContainer, all.startOffset);
	if (taken.compareBoundaryPoints(Range.END_TO_END, all) > 0)
		taken.setEnd(all.endContainer, all.endOffset);
	return taken.toString().trim() === chip.textContent?.trim();
}

/** A selection's content, where a chip it cuts through is only the words it took. */
export function chipsOf(range: Range): DocumentFragment {
	const fragment = range.cloneContents();
	const chips = Array.from(fragment.querySelectorAll("[data-chip]"));
	const at = (node: Node) =>
		(node instanceof Element ? node : node.parentElement)?.closest(
			"[data-chip]",
		);
	const first = at(range.startContainer);
	const last = at(range.endContainer);
	if (first && !chipWhole(range, first)) chips[0]?.removeAttribute("data-chip");
	if (last && !chipWhole(range, last))
		chips.at(-1)?.removeAttribute("data-chip");
	return fragment;
}

/** Every chip in a copied fragment as the composer's own element: its words, no icon or button. */
export function keepChips(root: ParentNode): void {
	for (const el of Array.from(
		root.querySelectorAll<HTMLElement>("[data-chip]"),
	)) {
		const span = document.createElement("span");
		span.dataset.chip = el.dataset.chip;
		span.textContent = el.textContent?.trim() ?? "";
		el.replaceWith(span);
	}
}

/** Where each reference's words sit in the sent text; one whose words are not there has no place. */
export function placeReferences(
	text: string,
	references: readonly ReferenceRef[],
): { ref: ReferenceRef; at: number; end: number }[] {
	const placed: { ref: ReferenceRef; at: number; end: number }[] = [];
	for (const ref of references) {
		const words = chipText({ chip: "ref", ref });
		let at = text.indexOf(words);
		while (
			at >= 0 &&
			placed.some((p) => at < p.end && p.at < at + words.length)
		)
			at = text.indexOf(words, at + 1);
		if (at >= 0) placed.push({ ref, at, end: at + words.length });
	}
	return placed.sort((a, b) => a.at - b.at);
}
