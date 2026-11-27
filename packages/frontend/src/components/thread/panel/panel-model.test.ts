// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	afterClose,
	type PanelTab,
	panelSearchOf,
	paneAvailability,
	panelTabs,
	shownTab,
} from "./panel-model";

describe("panelTabs (#1024)", () => {
	it.each([
		[
			"incident",
			[
				{ id: "thread", label: "Details" },
				{ id: "kind", label: "Incident" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"schedule",
			[
				{ id: "thread", label: "Details" },
				{ id: "kind", label: "Runs" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"service",
			[
				{ id: "thread", label: "Details" },
				{ id: "kind", label: "Service" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"project",
			[
				{ id: "thread", label: "Details" },
				{ id: "kind", label: "Project" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"none",
			[
				{ id: "thread", label: "Details" },
				{ id: "changes", label: "Changes" },
			],
		],
	] as const)(
		"panelTabs exact list for kind %s with thread:true, changes:true, browser:false",
		(kind, expected) => {
			expect(
				panelTabs({
					kind,
					thread: true,
					changes: true,
					browser: false,
				}),
			).toEqual(expected);
		},
	);

	it("drops Changes when changes is false", () => {
		expect(
			panelTabs({
				kind: "incident",
				thread: true,
				changes: false,
				browser: false,
			}),
		).toEqual([
			{ id: "thread", label: "Details" },
			{ id: "kind", label: "Incident" },
		]);
	});

	it("appends Browser when browser is true", () => {
		expect(
			panelTabs({
				kind: "incident",
				thread: true,
				changes: true,
				browser: true,
			}),
		).toEqual([
			{ id: "thread", label: "Details" },
			{ id: "kind", label: "Incident" },
			{ id: "changes", label: "Changes" },
			{ id: "browser", label: "Browser" },
		]);
	});
});

describe("paneAvailability (audit §4: tabs exist once opened, where they can)", () => {
	it("Changes and Files are unavailable for an unmapped workspace; Files is available for a folder; both for a single repo", () => {
		const noCode = {
			ok: false,
			why: "This thread has no code worktree.",
			next: "Start a thread from a project to get one.",
		};
		expect(paneAvailability("changes", { layout: "unmapped" })).toEqual(noCode);
		expect(paneAvailability("files", { layout: "unmapped" })).toEqual(noCode);
		expect(paneAvailability("changes", null)).toEqual(noCode);
		expect(paneAvailability("files", undefined)).toEqual(noCode);
		expect(paneAvailability("changes", { layout: "folder" })).toEqual({
			ok: false,
			why: "A plain folder has no git history to compare.",
			next: "Start a thread from a project to get one.",
		});
		expect(paneAvailability("files", { layout: "folder" })).toEqual({ ok: true });
		expect(paneAvailability("changes", { layout: "single" })).toEqual({ ok: true });
		expect(paneAvailability("files", { layout: "single" })).toEqual({ ok: true });
	});
});

describe("panelSearchOf (#1024)", () => {
	it("keeps valid panel, section, path, and line", () => {
		expect(
			panelSearchOf({
				panel: "changes",
				section: "plan",
				path: "src/a.ts",
				line: 12,
			}),
		).toEqual({
			panel: "changes",
			section: "plan",
			path: "src/a.ts",
			line: 12,
		});
	});

	it("drops panel bogus, line 0, and line x", () => {
		expect(
			panelSearchOf({
				panel: "bogus",
				line: "0",
			}),
		).toEqual({});

		expect(
			panelSearchOf({
				line: "x",
			}),
		).toEqual({});
	});
});

describe("shownTab (#1024)", () => {
	it("falls back to the first tab when the asked tab is missing or undefined", () => {
		const tabs: PanelTab[] = [
			{ id: "thread", label: "Details" },
			{ id: "changes", label: "Changes" },
		];
		expect(shownTab(tabs, undefined)).toBe("thread");
		expect(shownTab(tabs, "browser")).toBe("thread");
		expect(shownTab(tabs, "changes")).toBe("changes");
	});
});

describe("afterClose (#1193)", () => {
	it("promotes the split to the top pane and drops the split when the shown tab closes", () => {
		expect(
			afterClose({
				tabs: ["thread", "changes", "files"],
				shown: "thread",
				split: "changes",
				closing: ["thread"],
			}),
		).toEqual({ panel: "changes", split: undefined });
	});

	it("drops the split when its own tab closes, and keeps the shown tab on top", () => {
		expect(
			afterClose({
				tabs: ["thread", "changes", "files"],
				shown: "thread",
				split: "files",
				closing: ["files"],
			}),
		).toEqual({ panel: "thread", split: undefined });
	});

	it("keeps a split that differs from the tab that takes the top", () => {
		expect(
			afterClose({
				tabs: ["thread", "changes", "files"],
				shown: "thread",
				split: "files",
				closing: ["thread"],
			}),
		).toEqual({ panel: "changes", split: "files" });
	});
});
