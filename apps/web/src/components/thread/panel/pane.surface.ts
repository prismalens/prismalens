// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineSurface } from "@/components/kit/actions";

const ROWS = [
	"pane.keep",
	"pane.another",
	"-",
	"pane.splitRight",
	"pane.moveLeft",
	"pane.moveRight",
	"-",
	"pane.copyLink",
	"-",
	"pane.closeTab",
	"pane.closeOthers",
	"pane.closeRight",
	"pane.closeAll",
	"pane.reopen",
] as const;

/** A panel tab: right-click, Shift+F10, the Menu key and a long press (`more` is the gallery's drawing). */
export const paneTab = defineSurface({
	id: "pane.tab",
	label: "Tab actions",
	menus: { context: ROWS, more: ROWS },
	states: { default: "pane-tabs", phone: "pane-phone", menu: "pane-tab-menu" },
	marks: [],
	data: [
		"src/components/thread/panel/use-panel.ts#usePanel",
		"src/components/thread/panel/dock-store.ts#createDock",
	],
	words: {},
	why: {
		line: "Each tab on the side panel has a menu to keep, split, move, link to or close it, and to bring a closed one back.",
		issue: 1127,
	},
	tests: ["src/components/thread/panel/ThreadPanel.test.tsx"],
});
