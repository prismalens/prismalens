// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { define } from "@/registry/define";

export const appearanceColorScheme = define.setting({
	id: "appearance.colorScheme",
	page: "appearance",
	group: "Theme and text",
	anchor: "appearance-scheme",
	label: "Color scheme",
	sentence: "Light, dark or the system's.",
	also: "theme dark mode",
	description: "Light, dark, or follow the system. Kept in this browser.",
	default: { value: "dark" },
	scope: "device",
	store: { kind: "cookie", key: "prismalens-theme" },
	sensitivity: "read",
	options: [
		{ value: "system", label: "System" },
		{ value: "light", label: "Light" },
		{ value: "dark", label: "Dark" },
	],
});

export const appearanceInterfaceFont = define.setting({
	id: "appearance.interfaceFont",
	page: "appearance",
	group: "Theme and text",
	order: 1,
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
	options: [
		{ value: "plex", label: "IBM Plex Sans" },
		{ value: "system", label: "System font" },
	],
});

/** The right panel's width, set by dragging its border (#1101 category 21 item 5). */
export const appearancePanelWidth = define.setting({
	id: "appearance.panelWidth",
	page: "appearance",
	group: "Threads",
	order: 2,
	label: "Side panel width",
	sentence:
		"Drag the side panel's border to set it; double-click the border to reset it.",
	also: "right panel pane width resize drag",
	description:
		"The side panel's width in pixels. Unset fits the window. Follows you across devices.",
	default: { follows: "fit to window" },
	scope: "person",
	store: { kind: "settings", key: "ui.person", path: "values.pl.panelWidth" },
	sensitivity: "read",
	control: { kind: "gesture", where: "Drag the panel's border" },
});

/** How much of a thread shows folded (#1101 category 12 item 6); the first option is the default. */
export const appearanceTranscriptView = define.setting({
	id: "appearance.transcriptView",
	page: "appearance",
	group: "Threads",
	order: 1,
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
