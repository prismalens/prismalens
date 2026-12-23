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
} from "@prismalens/contracts";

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
	switch (target.type) {
		case "thread":
			return ref("thread", target.id, target.title ?? "Thread");
		case "file":
			return ref("file", target.path, target.path);
		case "pull_request": {
			const pr = target.pullRequest;
			return pr.repositoryId
				? ref(
						"pull_request",
						`${pr.repositoryId}:pull_request:${pr.number}`,
						`#${pr.number}${pr.title ? ` ${pr.title}` : ""}`,
					)
				: null;
		}
		case "artifact":
			return threadId
				? ref("artifact", `${threadId}/${target.id}`, target.title)
				: null;
		default:
			return null;
	}
}

/** A sent file, by its stored id. */
export const fileChipData = (f: { id: string; name: string }) =>
	ref("attachment", f.id, f.name || "File");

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
