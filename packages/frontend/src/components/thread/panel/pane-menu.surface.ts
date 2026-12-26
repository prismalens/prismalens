// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

/** The pane menu (`PaneMenu`), the tab row's `+`: each tool by its app key, then the New tab page. Tiling is on a tab's menu and that page. */
export const paneOpen = defineSurface({
	id: "pane.open",
	object: "app",
	label: "Add a tab",
	menus: {
		more: [
			"app.paneDetails",
			"app.paneChanges",
			"app.paneFiles",
			"app.paneBrowser",
			"app.terminal",
			"app.paneKind",
			"-",
			"app.paneAll",
		],
	},
	states: { default: "pane-menu", phone: "pane-menu" },
	marks: [],
	data: [
		"src/components/thread/panel/use-thread-panes.ts#useThreadPanes",
		"src/components/thread/panel/panel-model.ts#PANEL_IDS",
	],
	words: {},
	why: {
		line: "The plus on the tab row lists each tool the thread can open here, by its key; the terminal's row says why it can't open, and the New tab page says it for each.",
		issue: 1127,
	},
	tests: [
		"src/components/thread/panel/panel-model.test.ts",
		"e2e/journeys/diff-panes.spec.ts",
	],
});
