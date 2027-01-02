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
] as const;

/** The panel's `+`: a click or a right-click lists the types. */
export const paneOpen = defineSurface({
	id: "pane.open",
	object: "app",
	label: "Open a tab",
	menus: { context: [...ROWS, "-", "app.reopenTab"], more: ROWS },
	states: { default: "pane-menu", phone: "pane-menu", empty: "pane-new-tab" },
	marks: [],
});
