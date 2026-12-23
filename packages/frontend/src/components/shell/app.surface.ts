// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

/** The app as a whole: its app-wide keys, listed on the keyboard sheet and in Settings. */
export const appSurface = define.surface({
	id: "app",
	label: "App actions",
	menus: {
		more: [
			"app.search",
			"app.newThread",
			"app.foldSidebar",
			"app.terminal",
			"app.rightPanel",
			"app.help",
			"app.find",
			"app.findMessages",
			"app.transcriptView",
			"app.expandAll",
			"app.panePulls",
			"app.paneChanges",
			"app.paneFiles",
			"app.paneBrowser",
			"app.paneSubagents",
			"app.paneDetails",
			"app.paneKind",
			"app.paneAll",
			"app.closeTab",
			"app.reopenTab",
			"app.nextTab",
			"app.previousTab",
			"app.panelExpand",
			"app.add-agent",
		],
	},
	states: { default: "help", phone: "settings-shortcuts" },
	marks: [],
	data: ["src/lib/app-commands.ts#useAppCommand"],
	words: {},
	why: {
		line: "One list of the app's own actions, so each has one name and one key wherever it shows.",
		issue: 1101,
	},
	tests: ["src/lib/shortcuts.test.ts"],
});
