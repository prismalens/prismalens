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
});
