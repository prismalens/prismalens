// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { useFileTree } from "@pierre/trees/react";

type TreeModel = ReturnType<typeof useFileTree>["model"];

/** Frames a tree just shown gets to draw the row before the tree itself takes focus. */
const FRAMES = 10;

/** Focuses `path`'s row in a file tree that was just shown or mounted; returns what cancels it. */
export function focusTreeRow(
	model: TreeModel,
	path: string,
	onDone?: () => void,
): () => void {
	let left = FRAMES;
	const look = () => {
		const tree = model
			.getFileTreeContainer()
			?.shadowRoot?.querySelector<HTMLElement>("[role=tree]");
		const row = tree?.querySelector<HTMLElement>(
			`[role=treeitem][data-item-path="${CSS.escape(path)}"]`,
		);
		left -= 1;
		if (!row && left > 0) {
			frame = requestAnimationFrame(look);
			return;
		}
		if (!tree) return;
		if (!row) tree.tabIndex = -1;
		(row ?? tree).focus();
		onDone?.();
	};
	// The tree claims its first row during the initial layout pass.
	let frame = requestAnimationFrame(() => {
		frame = requestAnimationFrame(look);
	});
	return () => cancelAnimationFrame(frame);
}
