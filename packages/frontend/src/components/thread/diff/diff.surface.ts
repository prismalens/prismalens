// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The open file's header in the diff pane: ⋯ and right-click list the same rows. */
export const diffFile = defineSurface({
	id: "diff.file",
	object: "diffFile",
	label: "File actions",
	menus: {
		context: [
			"diffFile.view",
			"diffFile.openEditor",
			"diffFile.copyPath",
			"diffFile.attach",
			"diffFile.revert",
		],
		more: [
			"diffFile.view",
			"diffFile.openEditor",
			"diffFile.copyPath",
			"diffFile.attach",
			"diffFile.revert",
		],
	},
	states: { default: "diff-file-menu", phone: "diff-file-menu" },
	marks: ["risk"],
	data: [
		"investigations.getChanges",
		"investigations.getChangesPatch",
		"investigations.getChangesFile",
		"investigations.revertChanges",
		"runWorkspaces.openInEditor",
		"src/components/thread/diff/use-scoped-changes.ts#useFilePatch",
		"src/components/thread/diff/use-scoped-changes.ts#useRevert",
	],
	words: {},
	why: {
		line: "The open file's header in the diff pane lists what to do with that one file: view it, open it in an editor, copy its path, attach it or revert it.",
		issue: 973,
	},
	tests: ["e2e/journeys/diff-panes.spec.ts"],
});

const TREE_ROW = [
	"diffFile.open",
	"diffFile.view",
	"diffFile.openEditor",
	"-",
	"diffFile.copyPath",
	"diffFile.attach",
] as const;

/** A changed file in the diff's tree: right-click, Shift+F10 and the Menu key on its row. */
export const diffTree = defineSurface({
	id: "diff.tree",
	object: "diffFile",
	label: "File actions",
	menus: { context: TREE_ROW, more: TREE_ROW },
	states: { default: "diff-tree-menu", phone: "diff-tree-menu" },
	marks: ["risk"],
	data: [
		"investigations.getChanges",
		"src/components/thread/diff/use-scoped-changes.ts#useScopedChanges",
	],
	words: { conditions: ["huge.diff"] },
	why: {
		line: "The changed files of the open diff are listed as a tree, and a right-click on a row opens, views, copies or attaches that file.",
		issue: 973,
	},
});

const LINE = [
	"diffLine.comment",
	"diffLine.quote",
	"-",
	"diffLine.copy",
	"diffLine.viewFile",
	"diffLine.openEditor",
] as const;

/** A line of the open diff: right-click it, or Shift+F10 in the focused diff for its first line. */
export const diffLine = defineSurface({
	id: "diff.line",
	object: "diffLine",
	label: "Line actions",
	menus: { context: LINE, more: LINE },
	states: { default: "diff-line-menu", phone: "diff-line-menu" },
	marks: [],
	data: [
		"investigations.getChangesPatch",
		"src/components/thread/diff/use-scoped-changes.ts#useFilePatch",
	],
	words: {},
	why: {
		line: "A line of the open diff can be commented on, quoted into the composer, copied, or opened in the file view or an editor.",
		issue: 1127,
	},
	tests: ["e2e/journeys/diff-panes.spec.ts"],
});
