// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const appearanceColorScheme = define.setting({
	id: "appearance.colorScheme",
	page: "appearance",
	anchor: "appearance-scheme",
	label: "Color scheme",
	sentence: "Light, dark or the system's.",
	also: "theme dark mode",
	description: "Light, dark, or follow the system. Kept in this browser.",
	default: { value: "dark" },
	scope: "device",
	store: { kind: "cookie", key: "prismalens-theme" },
	sensitivity: "read",
});

export const appearanceInterfaceFont = define.setting({
	id: "appearance.interfaceFont",
	page: "appearance",
	anchor: "appearance-font-row",
	label: "Interface font",
	sentence: "Everything except code, addresses and commands.",
	also: "typography",
	description:
		"The font for everything except code, addresses and commands: PrismaLens's own or the system's. Kept in this browser.",
	default: { value: "plex" },
	scope: "device",
	store: { kind: "cookie", key: "prismalens-font" },
	sensitivity: "read",
});

/** The right panel's width, set by dragging its border (#1101 category 21 item 5). */
export const appearancePanelWidth = define.setting({
	id: "appearance.panelWidth",
	page: "appearance",
	label: "Side panel width",
	sentence:
		"Drag the side panel's border to set it; double-click the border to reset it.",
	also: "right panel pane width resize drag",
	description:
		"The side panel's width in pixels. Unset fits the window. Follows you across devices.",
	default: { follows: "fits the window" },
	scope: "person",
	store: { kind: "settings", key: "ui.person", path: "values.pl.panelWidth" },
	sensitivity: "read",
});

/** The details box's block order and hidden rows; set in the box itself, so no Settings row draws it. */
export const appearanceDetailsBox = define.setting({
	id: "appearance.detailsBox",
	page: "appearance",
	label: "Details box",
	sentence:
		"Right-click a section of the box beside a thread to move it or choose what shows.",
	also: "reorder hide show sections project context schedules sub-agents reset",
	description:
		"The order of the details box's sections and which ones show. Unset is the default layout. Follows you across devices.",
	default: { follows: "the default layout" },
	scope: "person",
	store: { kind: "settings", key: "ui.person", path: "values.pl.detailsBox" },
	sensitivity: "read",
});

/** Whether a glance from a list opens a tab the next one replaces. */
export const appearanceTemporaryTabs = define.setting({
	id: "appearance.temporaryTabs",
	page: "appearance",
	anchor: "appearance-temporary-tabs",
	label: "Temporary tabs",
	sentence:
		"A file, pull request or sub-agent you open from a list is replaced by the next one until you keep it.",
	also: "side panel preview glance italic keep open",
	description:
		"In the side panel, a file, pull request or sub-agent opened from a list takes a temporary tab that the next one replaces. Off, each opens a tab that stays. Follows you across devices.",
	default: { value: "on" },
	scope: "person",
	store: {
		kind: "settings",
		key: "ui.person",
		path: "values.pl.temporaryTabs",
	},
	sensitivity: "read",
	options: [
		{ value: "on", label: "On" },
		{ value: "off", label: "Off" },
	],
});

/** Off, the panel is one row of tabs: no drag, no split, none of its tab commands. */
export const appearanceMovableTabs = define.setting({
	id: "appearance.movableTabs",
	page: "appearance",
	anchor: "appearance-movable-tabs",
	label: "Move and split tabs",
	sentence:
		"Experimental: drag a side panel tab to move it, or put two side by side.",
	also: "side panel drag split layout reopen closed tab experiment",
	description:
		"In the side panel, tabs can be dragged and split side by side, a thread's split comes back when you return, and commands close, reopen and step through tabs. Follows you across devices.",
	default: { value: "off" },
	scope: "person",
	store: {
		kind: "settings",
		key: "ui.person",
		path: "values.pl.movableTabs",
	},
	sensitivity: "read",
	options: [
		{ value: "off", label: "Off" },
		{ value: "on", label: "On" },
	],
});

/** How much of a thread shows folded (#1101 category 12 item 6); the first option is the default. */
export const appearanceTranscriptView = define.setting({
	id: "appearance.transcriptView",
	page: "appearance",
	anchor: "appearance-transcript-view",
	label: "Thread view",
	sentence:
		"Focus shows your messages, each turn's summary and its answer; Full opens everything.",
	also: "fold collapse expand density transcript steps tools focus full",
	description:
		"How much of a thread shows unfolded: Standard folds tool steps, Focus shows only your messages, each turn's summary and its answer, Full opens everything. Follows you across devices.",
	default: { value: "standard" },
	scope: "person",
	store: {
		kind: "settings",
		key: "ui.person",
		path: "values.pl.transcriptView",
	},
	sensitivity: "read",
	surfaces: ["message"],
	options: [
		{ value: "standard", label: "Standard" },
		{ value: "focus", label: "Focus" },
		{ value: "full", label: "Full" },
	],
});
