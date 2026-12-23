// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	afterClose,
	type PanelTab,
	panelSearchOf,
	panelTabs,
	shownTab,
} from "./panel-model";

describe("panelTabs (#1024)", () => {
	it.each([
		[
			"schedule",
			[
				{ id: "kind", label: "Runs" },
				{ id: "thread", label: "Details" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"project",
			[
				{ id: "kind", label: "Project" },
				{ id: "thread", label: "Details" },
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
				kind: "project",
				thread: true,
				changes: false,
				browser: false,
			}),
		).toEqual([
			{ id: "kind", label: "Project" },
			{ id: "thread", label: "Details" },
		]);
	});

	it("appends Browser when browser is true, and includes Files and New tab when asked", () => {
		expect(
			panelTabs({
				kind: "project",
				thread: true,
				changes: true,
				files: true,
				browser: true,
				newTab: true,
			}),
		).toEqual([
			{ id: "kind", label: "Project" },
			{ id: "thread", label: "Details" },
			{ id: "changes", label: "Changes" },
			{ id: "files", label: "Files" },
			{ id: "browser", label: "Browser" },
			{ id: "new", label: "New tab" },
		]);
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

describe("panelSearchOf links by tab type", () => {
	it("reads a pull-request link by key as the same state as the old section link", () => {
		const state = { panel: "thread", section: "pull-requests:p1" };
		expect(panelSearchOf({ panel: "pull-request", key: "p1" })).toEqual(state);
		expect(panelSearchOf(state)).toEqual(state);
	});

	it("reads a file link by key and line as the files pane at that line", () => {
		expect(
			panelSearchOf({ panel: "file", key: "repo:a.ts", line: "3" }),
		).toEqual({ panel: "files", path: "repo:a.ts", line: 3 });
	});

	it("reads a sub-agent link by key as the thread pane's sub-agent section", () => {
		expect(panelSearchOf({ panel: "sub-agent", key: "s1" })).toEqual({
			panel: "thread",
			section: "sub-agent:s1",
		});
	});

	it("opens nothing for a terminal link", () => {
		expect(panelSearchOf({ panel: "terminal" })).toEqual({});
	});

	it("opens nothing for a keyed type without a key, or an unknown panel", () => {
		expect(panelSearchOf({ panel: "pull-request" })).toEqual({});
		expect(panelSearchOf({ panel: "nope", key: "p1" })).toEqual({});
	});

	it.each([
		{ panel: "changes" },
		{ panel: "files" },
		{ panel: "browser" },
		{ panel: "thread" },
		{ panel: "kind" },
		{ panel: "new" },
		{ panel: "thread", section: "pull-requests" },
		{ panel: "thread", section: "threads" },
		{ panel: "files", path: "repo:a.ts", line: 3, view: "file" },
		{ panel: "changes", scope: "turn", turn: 0, view: "diff", split: "thread" },
		{ panel: "changes", path: "repo:a.ts", scope: "uncommitted" },
	])("reads the old pane link %o exactly as before", (link) => {
		expect(panelSearchOf(link)).toEqual(link);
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
