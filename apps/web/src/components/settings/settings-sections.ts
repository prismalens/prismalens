// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The settings pages as data, apart from the frame that draws them: the settings route
// validates its search with them on every page's first paint (#1101 category 12).

import type { PreviewId } from "@prismalens/wire/config/previews";

export type SettingsTab =
	| "general"
	| "projects"
	| "pullRequests"
	| "triggers"
	| "models"
	| "permissions"
	| "organizer"
	| "agent"
	| "tools"
	| "apps"
	| "appearance"
	| "notifications"
	| "shortcuts"
	| "browser"
	| "usage"
	| "runs"
	| "gitHosts"
	| "devices"
	| "telemetry"
	| "previews"
	| "about";

/** The page list's headings, in order. */
export const SETTINGS_NAV_GROUPS = [
	"This app",
	"Agents and limits",
	"Projects and Git",
	"Usage and about",
] as const;

export interface SettingsSectionItem {
	tab: SettingsTab;
	/** The page's one name: in the list, as its heading and in search. */
	label: string;
	/** The heading it sits under in the page list. */
	under: (typeof SETTINGS_NAV_GROUPS)[number];
	/** The preview the whole page belongs to; hidden while it is off. */
	preview?: PreviewId;
}

/** The page Settings opens on. */
export const FIRST_SETTINGS_TAB: SettingsTab = "general";

/** Every settings page, flat and in order: the list beside each page, and the phone's landing page. */
export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
	{ tab: "general", label: "General", under: "This app" },
	{ tab: "appearance", label: "Appearance", under: "This app" },
	{ tab: "notifications", label: "Notifications", under: "This app" },
	{ tab: "shortcuts", label: "Keyboard shortcuts", under: "This app" },
	{ tab: "devices", label: "Devices", under: "This app" },
	{ tab: "agent", label: "Agents", under: "Agents and limits" },
	{ tab: "models", label: "Models", under: "Agents and limits" },
	{ tab: "permissions", label: "Permissions", under: "Agents and limits" },
	{ tab: "organizer", label: "Limits", under: "Agents and limits" },
	{ tab: "tools", label: "Tools", under: "Agents and limits" },
	{
		tab: "apps",
		label: "Connected apps",
		under: "Agents and limits",
		preview: "connected-apps",
	},
	{ tab: "projects", label: "Projects", under: "Projects and Git" },
	{ tab: "runs", label: "Runs", under: "Projects and Git" },
	{ tab: "pullRequests", label: "Pull requests", under: "Projects and Git" },
	{ tab: "gitHosts", label: "Git hosts", under: "Projects and Git" },
	{ tab: "triggers", label: "Schedules", under: "Projects and Git" },
	{ tab: "browser", label: "Browser", under: "Projects and Git" },
	{ tab: "usage", label: "Usage", under: "Usage and about" },
	{ tab: "telemetry", label: "Usage data", under: "Usage and about" },
	{ tab: "previews", label: "Previews", under: "Usage and about" },
	{ tab: "about", label: "About", under: "Usage and about" },
];

/** The pages under each heading. */
export const SETTINGS_NAV = SETTINGS_NAV_GROUPS.map((group) => ({
	group,
	pages: SETTINGS_SECTIONS.filter((s) => s.under === group),
}));

/** The headings and pages to list: a hidden page is left out, and so is a heading with no page left. */
export const shownNav = (hidden: ReadonlySet<SettingsTab>) =>
	SETTINGS_NAV.map(({ group, pages }) => ({
		group,
		pages: pages.filter((p) => !hidden.has(p.tab)),
	})).filter((g) => g.pages.length > 0);
