// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import { routerAt } from "@/test/router";
import { Route, legacySettingsTarget, validateSettingsSearch } from "./route";

// The router merges `{ ...raw, ...validated }`; the merge is what Settings reads.
const merged = (raw: Record<string, unknown>) => ({
	...raw,
	...validateSettingsSearch(raw),
});

describe("Settings tab search (w8-2)", () => {
	it("drops an unknown tab so Settings falls back to the default", () => {
		expect(merged({ tab: "nope" }).tab).toBeUndefined();
		expect(merged({ tab: 3 }).tab).toBeUndefined();
	});

	it("keeps a known tab", () => {
		expect(merged({ tab: "notifications" }).tab).toBe("notifications");
		expect(merged({ tab: "general" }).tab).toBe("general");
		expect(merged({ tab: "appearance" }).tab).toBe("appearance");
		expect(merged({ tab: "agent" }).tab).toBe("agent");
	});

	it("passes a project through the router to the agent page's search, from a URL and from a navigation (#1180)", async () => {
		const router = await routerAt("/settings?tab=agent&agent=codex&repositoryId=r-2");
		const page = () => router.state.matches.at(-1);
		const loaded = [router.state.status, page()?.routeId, page()?.search];
		await router.navigate({ to: "/settings", search: { tab: "agent", agent: "codex", repositoryId: "r-3" } });
		expect([loaded, page()?.search]).toEqual([
			["idle", "/_authenticated/settings/", { tab: "agent", agent: "codex", repositoryId: "r-2" }],
			{ tab: "agent", agent: "codex", repositoryId: "r-3" },
		]);
	});

	it("sends a tab from before #848 to its new page", () => {
		expect(legacySettingsTarget("?tab=integrations")).toEqual({
			tab: "notifications",
		});
		expect(legacySettingsTarget("?tab=harness")).toEqual({
			tab: "agent",
		});
		expect(legacySettingsTarget("?tab=danger")).toEqual({
			tab: "about",
			hash: "danger-zone",
		});
	});

	it("redirects legacy tabs in beforeLoad", () => {
		const beforeLoad = Route.options.beforeLoad as (ctx: {
			location: { searchStr: string };
		}) => void;
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=integrations" } }),
		).toThrow();
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=harness" } }),
		).toThrow();
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=danger" } }),
		).toThrow();
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=general" } }),
		).not.toThrow();
	});
});

describe("Projects and Schedules tabs", () => {
	it("keeps projects and triggers as known tabs", () => {
		expect(merged({ tab: "projects" }).tab).toBe("projects");
		expect(merged({ tab: "triggers" }).tab).toBe("triggers");
	});

	it("keeps add only on the Projects and Agent tabs, from 1, true and the boolean", () => {
		expect(merged({ tab: "agent", add: true }).add).toBe(true);
		expect(
			merged({ tab: "agent", agent: "codex", add: true }).add,
		).toBeUndefined();
		expect(merged({ tab: "projects", add: "1" }).add).toBe(true);
		expect(merged({ tab: "projects", add: 1 }).add).toBe(true);
		expect(merged({ tab: "projects", add: "true" }).add).toBe(true);
		expect(merged({ tab: "projects", add: true }).add).toBe(true);
		// A refused add is named undefined, so the router's merge over the raw query cannot keep it.
		expect(merged({ tab: "projects", add: "0" }).add).toBeUndefined();
		expect(merged({ tab: "projects", add: "false" }).add).toBeUndefined();
		expect(merged({ tab: "projects", add: 2 }).add).toBeUndefined();
		expect(merged({ tab: "triggers", add: "1" }).add).toBeUndefined();
		expect(merged({ tab: "projects" }).add).toBeUndefined();
		expect(merged({ tab: "projects", add: "0" }).add === true).toBe(false);
		expect(merged({ tab: "projects", add: "false" }).add === true).toBe(false);
		expect(merged({ tab: "projects", add: 2 }).add === true).toBe(false);
		expect(merged({ tab: "triggers", add: "1" }).add === true).toBe(false);
		expect(merged({ tab: "projects" }).add === true).toBe(false);
	});

	it("does not treat a live ?tab=projects or ?tab=triggers as an old tab", () => {
		const beforeLoad = Route.options.beforeLoad as (ctx: {
			location: { searchStr: string };
		}) => void;
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=projects&add=1" } }),
		).not.toThrow();
		expect(() =>
			beforeLoad({ location: { searchStr: "?tab=triggers" } }),
		).not.toThrow();
	});
});

describe("Old tabs on a page load (#1020)", () => {
	type Ctx = {
		location: { searchStr: string };
		search?: { legacy?: string; legacyAgent?: string };
	};
	const beforeLoad = () => Route.options.beforeLoad as (ctx: Ctx) => void;
	const target = (ctx: Ctx) => {
		try {
			beforeLoad()(ctx);
		} catch (e) {
			return (e as { options?: { to?: string; search?: unknown } }).options;
		}
		return undefined;
	};

	it("keeps an old tab under its own key, and nothing for an unknown one", () => {
		expect(merged({ tab: "schedules" }).legacy).toBe("schedules");
		expect(merged({ tab: "harness", agent: "codex" })).toMatchObject({
			legacy: "harness",
			legacyAgent: "codex",
		});
		expect("legacy" in validateSettingsSearch({ tab: "nope" })).toBe(false);
		expect("legacy" in validateSettingsSearch({ tab: "general" })).toBe(false);
	});

	it("moves an old tab when the URL itself no longer carries it", () => {
		expect(
			target({ location: { searchStr: "" }, search: { legacy: "schedules" } }),
		).toMatchObject({ to: "/settings", search: { tab: "triggers" } });
		expect(
			target({
				location: { searchStr: "" },
				search: { legacy: "harness", legacyAgent: "codex" },
			})?.search,
		).toEqual({ tab: "agent", agent: "codex" });
		expect(
			target({ location: { searchStr: "?tab=schedules" } }),
		).toMatchObject({ to: "/settings", search: { tab: "triggers" } });
	});
});

describe("Settings agent page search (#907)", () => {
	it("keeps a known agent only under the Agent tab", () => {
		expect(merged({ tab: "agent", agent: "codex" }).agent).toBe("codex");
		expect(merged({ tab: "agent", agent: "local" }).agent).toBe("local");
		expect(merged({ tab: "devices", agent: "codex" }).agent).toBeUndefined();
		expect(merged({ agent: "codex" }).agent).toBeUndefined();
		expect(merged({ tab: "agent", agent: "nope" }).agent).toBeUndefined();
	});
});

describe("Legacy agent links (#911)", () => {
	it("keeps the agent when ?tab=harness redirects to Agent", () => {
		expect(legacySettingsTarget("?tab=harness&agent=codex")).toEqual({
			tab: "agent",
			agent: "codex",
		});
		expect(legacySettingsTarget('?tab="harness"&agent="codex"')).toEqual({
			tab: "agent",
			agent: "codex",
		});
		expect(legacySettingsTarget("?tab=harness&agent=nope")).toEqual({
			tab: "agent",
		});
		const beforeLoad = Route.options.beforeLoad as (ctx: {
			location: { searchStr: string };
		}) => void;
		let thrown: unknown;
		try {
			beforeLoad({ location: { searchStr: "?tab=harness&agent=codex" } });
		} catch (e) {
			thrown = e;
		}
		expect(
			(thrown as { options?: { search?: unknown } }).options?.search,
		).toEqual({ tab: "agent", agent: "codex" });
	});
});

describe("Settings ?server= opens one tool's page", () => {
	it("keeps a server's name on the Tools tab", () => {
		expect(merged({ tab: "tools", server: "docs-2" }).server).toBe("docs-2");
	});

	it.each([
		["a number", 3],
		["a list", ["docs"]],
		["not a server name", "Docs Search"],
	])("drops %s", (_what, server) => {
		expect(merged({ tab: "tools", server }).server).toBeUndefined();
	});

	it("drops it on another tab", () => {
		expect(merged({ tab: "general", server: "docs" }).server).toBeUndefined();
	});
});
