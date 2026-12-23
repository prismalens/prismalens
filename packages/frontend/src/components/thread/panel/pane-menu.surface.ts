// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const ROWS = [
	"app.paneBrowser",
	"app.terminal",
	"app.paneChanges",
	"app.paneFiles",
	"app.panePulls",
	"app.paneSubagents",
	"app.paneDetails",
	"app.paneKind",
	"-",
	"app.reopenTab",
] as const;

/** The panel's `+`: a click opens the list with its search, a right-click these rows. */
export const paneOpen = defineSurface({
	id: "pane.open",
	object: "app",
	label: "Open a tab",
	menus: { context: ROWS, more: ROWS },
	states: { default: "pane-menu", phone: "pane-menu", empty: "pane-new-tab" },
	marks: [],
	data: [
		"src/components/thread/panel/use-thread-panes.ts#useThreadPanes",
		"src/components/thread/panel/panel-tabs.ts#PANEL_TABS",
	],
	words: {},
	why: {
		line: "The plus on the tab row opens a tab or a file by name, and says why a type cannot open here.",
		issue: 1127,
	},
	tests: ["src/components/thread/panel/ThreadPanel.test.tsx"],
});
