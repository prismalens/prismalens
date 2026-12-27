// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
	afterClose,
	arrangeTabs,
	type PanelTab,
	panelSearchOf,
	panelTabs,
	rememberedLayout,
	rememberedTab,
	shownTab,
} from "./panel-model";

const host = new QueryClient();

describe("a command read whole", () => {
	it("needs the ask that wants to run it, and never sits under another pane", () => {
		expect(panelSearchOf({ panel: "command", command: "a1" })).toEqual({
			panel: "command",
			command: "a1",
		});
		expect(panelSearchOf({ panel: "command" })).toEqual({});
		expect(panelSearchOf({ panel: "changes", split: "command" })).toEqual({
			panel: "changes",
		});
	});

	it("is a tab only while it is the shown pane", () => {
		const with_ = (command: boolean) =>
			panelTabs({ kind: null, changes: false, browser: false, command });
		expect(with_(true)).toEqual([{ id: "command", label: "Command" }]);
		expect(with_(false)).toEqual([]);
	});
});

describe("panelTabs (#1024)", () => {
	it.each([
		[
			"schedule",
			[
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"project",
			[
				{ id: "kind", label: "Project" },
				{ id: "changes", label: "Changes" },
			],
		],
		[
			"none",
			[
				{ id: "changes", label: "Changes" },
			],
		],
	] as const)(
		"panelTabs exact list for kind %s with changes:true, browser:false",
		(kind, expected) => {
			expect(
				panelTabs({
					kind,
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
				changes: false,
				browser: false,
			}),
		).toEqual([
			{ id: "kind", label: "Project" },
		]);
	});

	it("lists Pull requests, Sub-agents, Files, Browser and New tab when asked", () => {
		expect(
			panelTabs({
				kind: "project",
				pullRequests: true,
				subagents: true,
				changes: true,
				files: true,
				browser: true,
				newTab: true,
			}),
		).toEqual([
			{ id: "kind", label: "Project" },
			{ id: "pull-requests", label: "Pull requests" },
			{ id: "sub-agents", label: "Sub-agents" },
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
	it("reads a pull-request link by key as its place in the Pull requests tab", () => {
		const state = { panel: "pull-requests", section: "pull-requests:p1" };
		expect(panelSearchOf({ panel: "pull-request", key: "p1" })).toEqual(state);
		expect(panelSearchOf(state)).toEqual(state);
	});

	it("reads a file link by key and line as the files pane at that line", () => {
		expect(
			panelSearchOf({ panel: "file", key: "repo:a.ts", line: "3" }),
		).toEqual({ panel: "files", path: "repo:a.ts", line: 3 });
	});

	it("reads a sub-agent link by key as its place in the Sub-agents tab", () => {
		expect(panelSearchOf({ panel: "sub-agent", key: "s1" })).toEqual({
			panel: "sub-agents",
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
		{ panel: "pull-requests" },
		{ panel: "sub-agents" },
		{ panel: "kind" },
		{ panel: "new" },
		{ panel: "files", path: "repo:a.ts", line: 3, view: "file" },
		{ panel: "changes", scope: "turn", turn: 0, view: "diff", split: "kind" },
		{ panel: "changes", path: "repo:a.ts", scope: "uncommitted" },
	])("reads the pane link %o as it is", (link) => {
		expect(panelSearchOf(link)).toEqual(link);
	});
});

describe("addresses and layouts that name the old Details tab", () => {
	it.each([
		[{ panel: "thread" }, { box: "workspace" }],
		[{ panel: "details" }, { box: "workspace" }],
		[{ panel: "thread", section: "plan" }, { box: "workspace" }],
		[{ panel: "thread", section: "steps" }, { box: "workspace" }],
		[{ panel: "thread", section: "machine" }, { box: "machine" }],
		[{ panel: "thread", split: "changes" }, { panel: "changes" }],
		[{ panel: "changes", split: "thread" }, { panel: "changes" }],
		[
			{ panel: "thread", section: "pull-requests" },
			{ panel: "pull-requests" },
		],
		[
			{ panel: "thread", section: "pull-requests:p1", split: "files" },
			{
				panel: "pull-requests",
				section: "pull-requests:p1",
				split: "files",
			},
		],
		[{ panel: "thread", section: "threads" }, { panel: "sub-agents" }],
		[
			{ panel: "thread", section: "sub-agent:s1" },
			{ panel: "sub-agents", section: "sub-agent:s1" },
		],
	])("%o opens as %o, with nothing left of the old name", (link, state) => {
		// The router lays the result over the raw address.
		const seen = { ...link, ...panelSearchOf(link) };
		expect(seen).toEqual(state);
	});

	it("drops the old tab from a thread's remembered tab and layout, and keeps the rest", () => {
		localStorage.setItem("pl.panel.tab.t1", "thread");
		localStorage.setItem(
			"pl.panel.layout.t1",
			JSON.stringify({
				split: "thread",
				ratio: 0.3,
				opened: ["thread", "browser"],
				closed: ["thread"],
				order: ["changes", "thread", "files"],
				browserUrl: null,
			}),
		);
		expect(rememberedTab(host, "t1")).toBe(undefined);
		expect(rememberedLayout(host, "t1")).toEqual({
			split: null,
			ratio: 0.3,
			opened: ["browser"],
			closed: [],
			order: ["changes", "files"],
			browserUrl: null,
		});
	});
});

describe("arrangeTabs", () => {
	it("gives the New tab page when a thread has no tab of its own left", () => {
		expect(arrangeTabs([], { closed: [], order: [] })).toEqual([
			{ id: "new", label: "New tab" },
		]);
		expect(
			arrangeTabs([{ id: "changes", label: "Changes" }], {
				closed: ["changes"],
				order: [],
			}),
		).toEqual([{ id: "new", label: "New tab" }]);
	});
});

describe("shownTab (#1024)", () => {
	it("falls back to the first tab when the asked tab is missing or undefined", () => {
		const tabs: PanelTab[] = [
			{ id: "kind", label: "Project" },
			{ id: "changes", label: "Changes" },
		];
		expect(shownTab(tabs, undefined)).toBe("kind");
		expect(shownTab(tabs, "browser")).toBe("kind");
		expect(shownTab(tabs, "changes")).toBe("changes");
	});
});

describe("afterClose (#1193)", () => {
	it("promotes the split to the top pane and drops the split when the shown tab closes", () => {
		expect(
			afterClose({
				tabs: ["kind", "changes", "files"],
				shown: "kind",
				split: "changes",
				closing: ["kind"],
			}),
		).toEqual({ panel: "changes", split: undefined });
	});

	it("drops the split when its own tab closes, and keeps the shown tab on top", () => {
		expect(
			afterClose({
				tabs: ["kind", "changes", "files"],
				shown: "kind",
				split: "files",
				closing: ["files"],
			}),
		).toEqual({ panel: "kind", split: undefined });
	});

	it("keeps a split that differs from the tab that takes the top", () => {
		expect(
			afterClose({
				tabs: ["kind", "changes", "files"],
				shown: "kind",
				split: "files",
				closing: ["kind"],
			}),
		).toEqual({ panel: "changes", split: "files" });
	});
});
