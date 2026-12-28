// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { tabsOf } from "./open-tab";
import { searchOfTab } from "./panel-places";
import { findPanelTab, PANEL_TABS, panelTabOf } from "./panel-tabs";

describe("PANEL_TABS", () => {
	it("lists the offered types in the order the + menu lists them", () => {
		expect(PANEL_TABS.filter((t) => t.offer).map((t) => t.id)).toEqual([
			"browser",
			"terminal",
			"changes",
			"files",
			"pull-requests",
			"sub-agents",
		]);
	});

	it("names the pane that draws each type and which types are keyed", () => {
		expect(
			Object.fromEntries(
				PANEL_TABS.map((t) => [
					t.id,
					`${t.pane}${"placeOf" in t ? " keyed" : ""}`,
				]),
			),
		).toEqual({
			changes: "changes",
			files: "files",
			file: "files keyed",
			command: "command keyed",
			browser: "browser",
			terminal: "terminal",
			"pull-requests": "pull-requests",
			"pull-request": "pull-requests keyed",
			"sub-agents": "sub-agents",
			"sub-agent": "sub-agents keyed",
			kind: "kind",
			page: "page keyed",
		});
	});

	it("panelTabOf and findPanelTab give the entry of an id, and nothing for an unknown value", () => {
		expect(findPanelTab("file")?.id).toBe("file");
		expect(findPanelTab("file")).toEqual({
			id: "file",
			...panelTabOf("file"),
		});
		expect(findPanelTab("nope")).toBe(undefined);
		expect(findPanelTab(5)).toBe(undefined);
	});
});

const ROUND_TRIPS = [
	[
		{ type: "command", key: "a1" },
		{ panel: "command", command: "a1" },
		[{ type: "command", key: "a1" }],
	],
	[
		{ type: "pull-request", key: "p1" },
		{ panel: "pull-requests", section: "pull-requests:p1" },
		[{ type: "pull-request", key: "p1" }],
	],
	[
		{ type: "pull-requests" },
		{ panel: "pull-requests" },
		[{ type: "pull-requests" }],
	],
	[{ type: "sub-agents" }, { panel: "sub-agents" }, [{ type: "sub-agents" }]],
	[
		{ type: "sub-agent", key: "s1" },
		{ panel: "sub-agents", section: "sub-agent:s1" },
		[{ type: "sub-agent", key: "s1" }],
	],
	[
		{ type: "file", key: "repo:src/a.ts", params: { line: 42 } },
		{ panel: "files", path: "repo:src/a.ts", line: 42 },
		[{ type: "file", key: "repo:src/a.ts" }],
	],
	[
		{ type: "changes", params: { scope: "turn", turn: 7 } },
		{ panel: "changes", scope: "turn", turn: 7 },
		[{ type: "changes" }],
	],
	[
		{ type: "changes", params: { scope: "turn", turn: 0 } },
		{ panel: "changes", scope: "turn", turn: 0 },
		[{ type: "changes" }],
	],
] as const;

describe("searchOfTab and tabsOf", () => {
	it.each(ROUND_TRIPS)(
		"searchOfTab of %o gives its search, and tabsOf reads it back",
		(tab, search, shown) => {
			expect(searchOfTab(tab)).toEqual(search);
			expect(tabsOf(search)).toEqual(shown);
		},
	);

	it.each([
		{ type: "terminal" },
		{ type: "file" },
		{ type: "pull-request" },
		{ type: "sub-agent" },
	] as const)("searchOfTab is null for %o", (tab) => {
		expect(searchOfTab(tab)).toBe(null);
	});

	it("tabsOf shows no tab for a closed panel or the new pane", () => {
		expect(tabsOf({})).toEqual([]);
		expect(tabsOf({ panel: "new" })).toEqual([]);
	});

	it("tabsOf lists the shown tab first, then the split's", () => {
		expect(tabsOf({ panel: "changes", split: "files" })).toEqual([
			{ type: "changes" },
			{ type: "files" },
		]);
	});
});
