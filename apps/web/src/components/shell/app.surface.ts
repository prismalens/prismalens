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
	data: ["src/lib/app-commands.ts#runAppCommand"],
	words: {},
	why: {
		line: "Every app-wide action has one entry, so its shortcut works, can be changed and is listed from the same place.",
		issue: 1101,
	},
	tests: [
		"src/components/thread/panel/no-details-tab.test.ts",
		"src/lib/shortcuts-actions.test.ts",
	],
});
