// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { beforeEach, describe, expect, it, vi } from "vitest";
import { allSettings } from "@/components/kit/registry";
import { SETTINGS_SECTIONS } from "./settings-sections";
import { searchSettings, settingRows } from "./settings-search";

let mockDesktopBridge: {
	keepAwake?: (enabled?: boolean) => Promise<boolean | null>;
} | null = null;

vi.mock("@/lib/desktop", () => ({
	desktopBridge: () => mockDesktopBridge,
}));

let mockIdleCompaction = true;
vi.mock("./ConversationSettings", async (importOriginal) => ({
	...(await importOriginal<typeof import("./ConversationSettings")>()),
	idleCompactionApplies: () => mockIdleCompaction,
}));

beforeEach(() => {
	mockDesktopBridge = null;
	mockIdleCompaction = true;
});

describe("settings search, read from the registry", () => {
	it("ranks the Models page's New thread first for 'model'", () => {
		expect(searchSettings("model")[0]?.name).toBe("New thread");
	});

	it("needs every word of a multi-word query, and finds Triggers for 'triggers cron'", () => {
		expect(searchSettings("triggers cron").map((r) => r.name)).toEqual([
			"Triggers",
		]);
		expect(searchSettings("triggers nonexistingwordxyz")).toEqual([]);
	});

	it("returns nothing for an empty query", () => {
		expect(searchSettings("")).toEqual([]);
		expect(searchSettings("   ")).toEqual([]);
	});

	it("says Always allow can cover requests in later sessions", () => {
		const row = searchSettings("always allow").find(
			(r) => r.anchor === "permissions-agents",
		);
		expect(row?.sentence).toBe(
			"New threads start at this level. Change a thread’s level in its message box. Always allow lets the agent decide which future requests your approval covers. The approval can also cover requests in later sessions.",
		);
	});

	it("lists every registered setting, the moved sub-agent rows included, and the keys", () => {
		const anchors = settingRows().map((r) => r.anchor);
		expect(anchors).toContain("harness-subagents-stop-row");
		expect(anchors).toContain("agent-threads-pairPerDay-row");
		expect(anchors).toContain("shortcut-app.search");
		expect(settingRows().filter((r) => r.tab !== "shortcuts")).toHaveLength(allSettings().length);
	});

	it("puts every registered setting on a page Settings has", () => {
		const tabs = new Set<string>(SETTINGS_SECTIONS.map((s) => s.tab));
		expect(allSettings().filter((s) => !tabs.has(s.page)).map((s) => s.id)).toEqual([]);
	});

	it("includes keep awake in search results only when desktopBridge().keepAwake is present", () => {
		mockDesktopBridge = null;
		expect(searchSettings("keep awake")).toEqual([]);

		mockDesktopBridge = {};
		expect(searchSettings("keep awake")).toEqual([]);

		mockDesktopBridge = { keepAwake: vi.fn(async () => false) };
		const hit = searchSettings("keep awake").find(
			(r) => r.anchor === "general-keep-awake-row",
		);
		expect(hit?.name).toBe("Keep the computer awake while agents work");
		expect(hit?.tab).toBe("general");
	});

	it("lists Compact idle conversations only while idle compaction applies to some agent", () => {
		const names = () => searchSettings("compact idle").map((r) => r.anchor);
		expect(names()).toEqual(["harness-compact-idle-row"]);
		mockIdleCompaction = false;
		expect(names()).toEqual([]);
	});
});

describe("where the MCP servers and shared instructions are", () => {
	it("finds Tools for 'mcp'", () => {
		expect(searchSettings("mcp").map((r) => r.anchor)).toContain(
			"tools-shared",
		);
	});

	it("keeps the old anchor on Shared instructions and puts tools-shared on Tools", () => {
		expect(
			settingRows()
				.filter((r) =>
					["agent-shared-set", "tools-shared"].includes(r.anchor ?? ""),
				)
				.map((r) => [r.anchor, r.tab, r.name]),
		).toEqual([
			["agent-shared-set", "agent", "Shared instructions"],
			["tools-shared", "tools", "Shared with your agents"],
		]);
	});
});
