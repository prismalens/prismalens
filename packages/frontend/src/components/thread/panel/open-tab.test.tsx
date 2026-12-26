// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import {
	openTab,
	subagentOf,
	tabsOf,
	useShownTabs,
	useTabHost,
} from "./open-tab";
import type { PanelSearch } from "./panel-model";
import { searchOfTab } from "./panel-places";
import { findPanelTab, PANEL_TABS, panelTabOf } from "./panel-tabs";

describe("PANEL_TABS", () => {
	it("lists the offered types in the order + shows them", () => {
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
			browser: "browser",
			terminal: "terminal",
			"pull-requests": "pull-requests",
			"pull-request": "pull-requests keyed",
			"sub-agents": "sub-agents",
			"sub-agent": "sub-agents keyed",
			kind: "kind",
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
		expect(tabsOf({ panel: "changes", split: "sub-agents" })).toEqual([
			{ type: "changes" },
			{ type: "sub-agents" },
		]);
	});

	it("subagentOf gives the sub-agent a search names, else null", () => {
		expect(subagentOf({ panel: "sub-agents", section: "sub-agent:s1" })).toBe(
			"s1",
		);
		expect(subagentOf({ panel: "changes", section: "sub-agent:s1" })).toBe(
			null,
		);
		expect(subagentOf({ panel: "sub-agents" })).toBe(null);
	});
});

type Host = Parameters<typeof useTabHost>[0];
const TOOLS: Host["tools"] = [
	{ id: "changes" },
	{ id: "files" },
	{ id: "browser" },
	{ id: "terminal" },
	{ id: "pull-requests" },
	{ id: "sub-agents" },
];

function Page({ host }: { host: Host }) {
	useTabHost(host);
	return null;
}

function Reader(props: { threadId: string; into: { current: unknown } }) {
	props.into.current = useShownTabs(props.threadId);
	return null;
}

/** A thread page and a reader of what the panel shows; `log` holds the page's calls in order. */
async function mountPage(over: Partial<Host> = {}, readerThread = "t1") {
	const log: unknown[][] = [];
	const host: Host = {
		threadId: "t1",
		search: {},
		subagentId: null,
		tools: TOOLS,
		kind: true,
		openPanel: vi.fn((next: PanelSearch) => log.push(["openPanel", next])),
		openPane: vi.fn((id) => log.push(["openPane", id])),
		viewSubagent: vi.fn((id) => log.push(["viewSubagent", id])),
		...over,
	};
	const shown = { current: [] as unknown };
	const reader = <Reader threadId={readerThread} into={shown} />;
	const app = await renderWithApp(
		<>
			<Page host={host} />
			{reader}
		</>,
	);
	const open = (tab: Parameters<typeof openTab>[0]) => {
		let result: boolean | undefined;
		act(() => {
			result = openTab(tab);
		});
		return result;
	};
	return { app, log, shown, open, reader };
}

describe("openTab with a thread page", () => {
	it("returns false with no thread page mounted", () => {
		expect(openTab({ type: "sub-agents" })).toBe(false);
	});

	it.each([
		[{ type: "pull-requests" }, "pull-requests"],
		[{ type: "sub-agents" }, "sub-agents"],
		[{ type: "changes" }, "changes"],
		[{ type: "files" }, "files"],
		[{ type: "browser" }, "browser"],
		[{ type: "kind" }, "kind"],
	] as const)(
		"%o has only a pane: it leaves the sub-agent, then opens pane %s",
		async (tab, pane) => {
			const { log, open } = await mountPage();
			expect(open(tab)).toBe(true);
			expect(log).toEqual([
				["viewSubagent", null],
				["openPane", pane],
			]);
		},
	);

	it.each(
		ROUND_TRIPS.filter(
			([tab]) =>
				tab.type !== "pull-requests" &&
				tab.type !== "sub-agents" &&
				tab.type !== "sub-agent",
		),
	)("%o leaves the sub-agent, then opens its search", async (tab, search) => {
		const { log, open } = await mountPage();
		expect(open(tab)).toBe(true);
		expect(log).toEqual([
			["viewSubagent", null],
			["openPanel", search],
		]);
	});

	it("opens the terminal pane and leaves the viewed sub-agent alone", async () => {
		const { log, open } = await mountPage({
			search: { panel: "sub-agents" },
			subagentId: "s1",
		});
		expect(open({ type: "terminal" })).toBe(true);
		expect(log).toEqual([["openPane", "terminal"]]);
	});

	it.each([
		[{}, "sub-agents"],
		[{ panel: "changes" }, "changes"],
	] as const)(
		"views a sub-agent over search %o in pane %s",
		async (search, pane) => {
			const { log, open } = await mountPage({ search });
			expect(open({ type: "sub-agent", key: "s1" })).toBe(true);
			expect(log).toEqual([
				["viewSubagent", "s1"],
				["openPanel", { panel: pane }],
			]);
		},
	);

	it.each([
		{ type: "changes" },
		{ type: "changes", params: { scope: "turn", turn: 7 } },
	] as const)(
		"returns false and moves nothing for %o when its tool is unavailable",
		async (tab) => {
			const { log, open } = await mountPage({
				tools: [
					{
						id: "changes",
						unavailable: { why: "No worktree.", next: "x", short: "No code" },
					},
				],
			});
			expect(open(tab)).toBe(false);
			expect(log).toEqual([]);
		},
	);

	it.each([
		{ type: "kind" },
		{ type: "terminal" },
		{ type: "file", key: "repo:src/a.ts" },
	] as const)(
		"returns false and moves nothing for %o when its thread has nothing for it",
		async (tab) => {
			const { log, open } = await mountPage({ tools: [], kind: false });
			expect(open(tab)).toBe(false);
			expect(log).toEqual([]);
		},
	);

	it("views the sub-agent a link names and opens the Sub-agents pane", async () => {
		const { log } = await mountPage({
			search: { panel: "sub-agents", section: "sub-agent:s1" },
		});
		expect(log).toEqual([
			["viewSubagent", "s1"],
			["openPanel", { panel: "sub-agents" }],
		]);
	});
});

describe("useShownTabs", () => {
	it("gives the tabs the page's search shows for that thread", async () => {
		const { shown } = await mountPage({
			search: { panel: "changes", split: "sub-agents" },
		});
		expect(shown.current).toEqual([
			{ type: "changes" },
			{ type: "sub-agents" },
		]);
	});

	it("is empty for another thread", async () => {
		const { shown } = await mountPage({ search: { panel: "changes" } }, "t2");
		expect(shown.current).toEqual([]);
	});

	it("gives only the viewed sub-agent while the panel is open", async () => {
		const { shown } = await mountPage({
			search: { panel: "changes", split: "sub-agents" },
			subagentId: "s1",
		});
		expect(shown.current).toEqual([{ type: "sub-agent", key: "s1" }]);
	});

	it("is empty with the panel closed, even while a sub-agent is viewed", async () => {
		const { shown } = await mountPage({ search: {}, subagentId: "s1" });
		expect(shown.current).toEqual([]);
	});

	it("empties, and openTab returns false, once the thread page unmounts", async () => {
		const { app, log, shown, open, reader } = await mountPage({
			search: { panel: "changes" },
		});
		expect(shown.current).toEqual([{ type: "changes" }]);
		await app.rerender(
			<>
				{null}
				{reader}
			</>,
		);
		expect(shown.current).toEqual([]);
		expect(open({ type: "sub-agents" })).toBe(false);
		expect(log).toEqual([]);
	});
});
