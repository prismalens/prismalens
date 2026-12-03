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
});
