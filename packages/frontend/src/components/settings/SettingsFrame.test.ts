// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { navOf, SETTINGS_NAV, SETTINGS_SECTIONS } from "./SettingsFrame";

describe("SETTINGS_SECTIONS (case 1)", () => {
	it("lists the settings pages in navigation order", () => {
		expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual([
			"General",
			"Projects",
			"Triggers",
			"Models",
			"Permissions",
			"Agent-started threads",
			"Agents",
			"Appearance",
			"Notifications",
			"Keyboard shortcuts",
			"Usage",
			"Runs",
			"Sources",
			"Git hosts",
			"Devices",
			"Usage data",
			"About",
		]);
		expect(SETTINGS_SECTIONS.map((s) => s.tab)).toEqual([
			"general",
			"projects",
			"triggers",
			"models",
			"permissions",
			"organizer",
			"agent",
			"appearance",
			"notifications",
			"shortcuts",
			"usage",
			"runs",
			"sources",
			"gitHosts",
			"devices",
			"telemetry",
			"about",
		]);
	});
});

describe("the folded settings list (#1101 cat 18)", () => {
	it("lists twelve entries beside each page", () => {
		expect(SETTINGS_NAV.map((n) => n.label)).toEqual([
			"General",
			"Projects",
			"Triggers",
			"Agents",
			"Models",
			"Appearance",
			"Shortcuts",
			"Notifications",
			"Usage",
			"Sources",
			"Git hosts",
			"About",
		]);
	});

	it("keeps every page reachable under exactly one entry", () => {
		const pages = SETTINGS_NAV.flatMap((n) => n.pages ?? [n.tab]);
		expect(pages.sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.tab).sort());
	});

	it("gives Projects and Triggers their own entries, with no pages under them", () => {
		expect(navOf("projects")?.label).toBe("Projects");
		expect(navOf("triggers")?.label).toBe("Triggers");
		expect(navOf("projects")?.pages).toBeUndefined();
		expect(navOf("triggers")?.pages).toBeUndefined();
	});

	it("files Permissions, Limits and Runs under Agents, Devices under Notifications, Models and Shortcuts on their own, and Usage data under About", () => {
		expect(navOf("permissions")?.label).toBe("Agents");
		expect(navOf("organizer")?.label).toBe("Agents");
		expect(navOf("runs")?.label).toBe("Agents");
		expect(navOf("models")?.label).toBe("Models");
		expect(navOf("shortcuts")?.label).toBe("Shortcuts");
		expect(navOf("telemetry")?.label).toBe("About");
		expect(navOf("devices")?.label).toBe("Notifications");
		expect(navOf("general")?.pages).toBeUndefined();
		expect(navOf("models")?.pages).toBeUndefined();
	});
});
