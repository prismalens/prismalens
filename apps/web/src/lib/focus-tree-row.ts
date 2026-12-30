// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { useFileTree } from "@pierre/trees/react";

type TreeModel = ReturnType<typeof useFileTree>["model"];

/** Frames a tree just shown gets to draw the row before the tree itself takes focus. */
const FRAMES = 10;

/** Opens the folders `path` is in: a row in a closed one is never drawn. */
export function openFoldersOf(model: TreeModel, path: string): void {
	for (const match of path.matchAll(/\//g)) {
		const folder = model.getItem(path.slice(0, match.index + 1));
		if (folder && "expand" in folder) folder.expand();
	}
}

/**
 * Focuses `path`'s row in a file tree that was just shown or mounted, unless the reader has
 * moved focus elsewhere by then; returns what cancels it.
 */
export function focusTreeRow(
	model: TreeModel,
	path: string,
	onDone?: () => void,
): () => void {
	let left = FRAMES;
	const look = () => {
		const host = model.getFileTreeContainer();
		const at = document.activeElement;
		// The control that led here is hidden or gone; the page or the sheet around may hold focus.
		const elsewhere =
			host && at?.checkVisibility() && !at.contains(host) && !host.contains(at);
		if (elsewhere) {
			onDone?.();
			return;
		}
		const tree = host?.shadowRoot?.querySelector<HTMLElement>("[role=tree]");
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
