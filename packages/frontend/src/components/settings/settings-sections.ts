// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The settings pages as data, apart from the frame that draws them: the settings route
// validates its search with them on every page's first paint (#1101 category 12).

export type SettingsTab =
	| "general"
	| "appearance"
	| "notifications"
	| "shortcuts"
	| "devices"
	| "agent"
	| "models"
	| "permissions"
	| "threads"
	| "organizer"
	| "projects"
	| "runs"
	| "pullRequests"
	| "gitHosts"
	| "triggers"
	| "browser"
	| "usage"
	| "telemetry"
	| "about";

export interface SettingsSectionItem {
	tab: SettingsTab;
	/** The page's one name: in the list, as its title and in search. */
	label: string;
	/** The label it sits under in the page list. */
	under: SettingsNavGroup;
	/** Its headings in order; each setting's `group` is one of them. */
	groups: readonly string[];
}

/** The page list's labels, in order. */
export const SETTINGS_NAV_GROUPS = [
	"App",
	"Work",
	"Code",
	"PrismaLens",
] as const;
export type SettingsNavGroup = (typeof SETTINGS_NAV_GROUPS)[number];

/** The list of every setting set away from its default: a view over the pages, not one of them. */
export const CHANGED_VIEW = "changed";
export type SettingsView = SettingsTab | typeof CHANGED_VIEW;

/** The page Settings opens on. */
export const FIRST_SETTINGS_TAB: SettingsTab = "general";

/** Every settings page, flat and in order: the list beside each page, and the phone's landing page. */
export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
	{
		tab: "general",
		label: "General",
		under: "App",
		groups: ["Window", "Files and power"],
	},
	{
		tab: "appearance",
		label: "Appearance",
		under: "App",
		groups: ["Theme and text", "Threads"],
	},
	{
		tab: "notifications",
		label: "Notifications",
		under: "App",
		groups: ["Threads", "This browser"],
	},
	{
		tab: "shortcuts",
		label: "Keyboard shortcuts",
		under: "App",
		groups: ["Shortcuts"],
	},
	{ tab: "devices", label: "Devices", under: "App", groups: ["Devices"] },
	{
		tab: "agent",
		label: "Agents",
		under: "Work",
		groups: ["Agents", "Checks", "PrismaLens set", "On each agent's page"],
	},
	{
		tab: "models",
		label: "Models",
		under: "Work",
		groups: ["Defaults", "Model picker"],
	},
	{
		tab: "permissions",
		label: "Permissions",
		under: "Work",
		groups: ["Each agent", "What agents receive"],
	},
	{
		tab: "threads",
		label: "Threads",
		under: "Work",
		groups: [
			"New threads",
			"Titles",
			"While you talk",
			"Long conversations",
			"Settling",
		],
	},
	{
		tab: "organizer",
		label: "Limits",
		under: "Work",
		groups: [
			"Runs",
			"Threads agents start",
			"Sub-agents in one turn",
			"Repeated prompts",
		],
	},
	{ tab: "projects", label: "Projects", under: "Code", groups: ["Projects"] },
	{
		tab: "runs",
		label: "Workspaces",
		under: "Code",
		groups: ["Checkout", "Commands", "After a run", "Disk"],
	},
	{
		tab: "pullRequests",
		label: "Pull requests",
		under: "Code",
		groups: ["Following", "New and merged"],
	},
	{
		tab: "gitHosts",
		label: "Git hosts",
		under: "Code",
		groups: ["Accounts", "Pictures"],
	},
	{ tab: "triggers", label: "Triggers", under: "Code", groups: ["Triggers"] },
	{ tab: "browser", label: "Browser", under: "Code", groups: ["Browser"] },
	{
		tab: "usage",
		label: "Usage",
		under: "PrismaLens",
		groups: ["Usage"],
	},
	{
		tab: "telemetry",
		label: "Privacy",
		under: "PrismaLens",
		groups: ["Privacy"],
	},
	{ tab: "about", label: "About", under: "PrismaLens", groups: ["About"] },
];
