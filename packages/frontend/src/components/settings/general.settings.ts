// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const generalSidebar = define.setting({
	id: "general.sidebar",
	page: "general",
	anchor: "general-sidebar-row",
	label: "Sidebar",
	sentence: "Folded shows icons only. Press [ to hide it.",
	also: "layout",
});

export const generalSettleQuietThreads = define.setting({
	id: "general.settleQuietThreads",
	page: "general",
	anchor: "general-settle-row",
	label: "Settle quiet threads",
	sentence:
		"Moves a quiet thread to Settled. Its scheduled jobs and PR watches keep running.",
});

export const generalOpenFilesIn = define.setting({
	id: "general.openFilesIn",
	page: "general",
	anchor: "general-editor-row",
	label: "Open files in",
	sentence: "The editor a file link opens in.",
	also: "editor vscode",
});

export const generalKeepAwake = define.setting({
	id: "general.keepAwake",
	page: "general",
	anchor: "general-keep-awake-row",
	label: "Keep the computer awake while agents work",
	sentence:
		"Only while plugged in. The screen can turn off, and the computer can sleep when agents are waiting for you.",
	also: "sleep power battery desktop",
});
