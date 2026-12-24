// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The settings pages as data, apart from the frame that draws them: the settings route
// validates its search with them on every page's first paint (#1101 category 12).

import type { PreviewId } from "@prismalens/config/previews";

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
	| "previews"
	| "about";

export interface SettingsSectionItem {
	tab: SettingsTab;
	label: string;
	/** The preview the whole page belongs to; hidden while it is off. */
	preview?: PreviewId;
}

/**
 * The settings pages, flat and in this order (#848, #1101 cat 18): the list
 * beside each page, and the phone's landing page. No headings, no lines.
 */
export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
	{ tab: "general", label: "General" },
	{ tab: "projects", label: "Projects" },
	{ tab: "pullRequests", label: "Pull requests" },
	{ tab: "triggers", label: "Triggers" },
	{ tab: "models", label: "Models" },
	{ tab: "permissions", label: "Permissions" },
	{ tab: "organizer", label: "Agent-started threads" },
	{ tab: "agent", label: "Agents" },
	{ tab: "appearance", label: "Appearance" },
	{ tab: "notifications", label: "Notifications" },
	{ tab: "shortcuts", label: "Keyboard shortcuts" },
	{ tab: "browser", label: "Browser" },
	{ tab: "usage", label: "Usage" },
	{ tab: "runs", label: "Runs" },
	{ tab: "gitHosts", label: "Git hosts" },
	{ tab: "devices", label: "Devices" },
	{ tab: "telemetry", label: "Usage data" },
	{ tab: "previews", label: "Previews" },
	{ tab: "about", label: "About" },
];
