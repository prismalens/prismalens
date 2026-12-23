// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const generalSidebar = define.setting({
	id: "general.sidebar",
	page: "general",
	group: "Window",
	anchor: "general-sidebar-row",
	label: "Sidebar",
	sentence: "Folded shows icons only. Press [ to hide it.",
	also: "layout",
	description:
		"Full shows names, Folded shows icons only. Kept in this browser.",
	default: { value: "full" },
	scope: "device",
	store: { kind: "browser", key: "pl.layout", path: "sidebarRest" },
	sensitivity: "read",
	options: [
		{ value: "full", label: "Full" },
		{ value: "folded", label: "Folded" },
	],
});

export const generalSettleQuietThreads = define.setting({
	id: "general.settleQuietThreads",
	page: "threads",
	group: "Settling",
	anchor: "general-settle-row",
	label: "Settle quiet threads",
	sentence:
		"Moves a quiet thread to Settled. Its scheduled jobs and PR watches keep running.",
	description:
		"Days without activity before a thread moves to Settled, 1 to 90. Its scheduled jobs and pull request watches keep running.",
	default: { value: 7 },
	scope: "server",
	store: { kind: "settings", key: "threads.list", path: "settleAfterDays" },
	sensitivity: "read",
	control: { kind: "number", min: 1, max: 90, unit: "days" },
});

export const generalOpenFilesIn = define.setting({
	id: "general.openFilesIn",
	page: "general",
	group: "Files and power",
	order: 1,
	anchor: "general-editor-row",
	label: "Open files in",
	sentence: "The editor a file link opens in.",
	also: "editor vscode",
	description:
		"The editor a file link opens in. System uses the program the operating system opens the file with.",
	default: { value: "system" },
	scope: "server",
	store: { kind: "settings", key: "threads.context", path: "editor" },
	sensitivity: "read",
	control: { kind: "own" },
	hostOnly: true,
});

export const generalKeepAwake = define.setting({
	id: "general.keepAwake",
	page: "general",
	group: "Files and power",
	order: 2,
	anchor: "general-keep-awake-row",
	label: "Keep the computer awake while agents work",
	sentence:
		"Only while plugged in. The screen can turn off, and the computer can sleep when agents are waiting for you.",
	also: "sleep power battery desktop",
	description:
		"The desktop app keeps the computer from sleeping while agents work, only while plugged in. The screen can still turn off.",
	default: { value: true },
	scope: "device",
	store: { kind: "file", key: "keep-awake.json" },
	sensitivity: "read",
	desktop: true,
});
