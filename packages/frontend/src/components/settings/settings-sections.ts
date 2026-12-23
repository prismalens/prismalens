// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The settings pages as data, apart from the frame that draws them: the settings route
// validates its search with them on every page's first paint (#1101 category 12).

export type SettingsTab =
	| "general"
	| "projects"
	| "pullRequests"
	| "triggers"
	| "models"
	| "permissions"
	| "organizer"
	| "agent"
	| "appearance"
	| "notifications"
	| "shortcuts"
	| "browser"
	| "usage"
	| "runs"
	| "gitHosts"
	| "devices"
	| "telemetry"
	| "about";

/** The page list's headings, in order. */
export const SETTINGS_NAV_GROUPS = [
	"App",
	"Work",
	"Code",
	"PrismaLens",
] as const;

export interface SettingsSectionItem {
	tab: SettingsTab;
	/** The page's one name: in the list, as its heading and in search. */
	label: string;
	/** The heading it sits under in the page list. */
	under: (typeof SETTINGS_NAV_GROUPS)[number];
}

/** The page Settings opens on. */
export const FIRST_SETTINGS_TAB: SettingsTab = "general";

/** Every settings page, flat and in order: the list beside each page, and the phone's landing page. */
export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
	{ tab: "general", label: "General", under: "App" },
	{ tab: "appearance", label: "Appearance", under: "App" },
	{ tab: "notifications", label: "Notifications", under: "App" },
	{ tab: "shortcuts", label: "Keyboard shortcuts", under: "App" },
	{ tab: "devices", label: "Devices", under: "App" },
	{ tab: "agent", label: "Agents", under: "Work" },
	{ tab: "models", label: "Models", under: "Work" },
	{ tab: "permissions", label: "Permissions", under: "Work" },
	{ tab: "organizer", label: "Limits", under: "Work" },
	{ tab: "projects", label: "Projects", under: "Code" },
	{ tab: "runs", label: "Runs", under: "Code" },
	{ tab: "pullRequests", label: "Pull requests", under: "Code" },
	{ tab: "gitHosts", label: "Git hosts", under: "Code" },
	{ tab: "triggers", label: "Triggers", under: "Code" },
	{ tab: "browser", label: "Browser", under: "Code" },
	{ tab: "usage", label: "Usage", under: "PrismaLens" },
	{ tab: "telemetry", label: "Usage data", under: "PrismaLens" },
	{ tab: "about", label: "About", under: "PrismaLens" },
];

/** The pages under each heading. */
export const SETTINGS_NAV = SETTINGS_NAV_GROUPS.map((group) => ({
	group,
	pages: SETTINGS_SECTIONS.filter((s) => s.under === group),
}));
