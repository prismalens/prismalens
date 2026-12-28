// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { SectionList } from "./SettingsFrame";
import { SETTINGS_NAV, SETTINGS_SECTIONS } from "./settings-sections";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const search = vi.hoisted(() => ({ query: "" }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		search,
		to,
		children,
		activeOptions: _,
		...rest
	}: {
		search?: { tab?: string };
		to: string;
		activeOptions?: unknown;
		children?: React.ReactNode;
	}) => (
		<a href={`${to}?tab=${search?.tab ?? ""}`} {...rest}>
			{children}
		</a>
	),
	useLocation: () => "",
	useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({
		getMutationCache: () => ({ subscribe: () => () => undefined }),
	}),
}));
vi.mock("@/components/shell/PageHeader", () => ({
	PageHeader: ({ children }: { children?: React.ReactNode }) => (
		<header>{children}</header>
	),
}));
vi.mock("@/hooks/use-page-title", () => ({ usePageTitle: () => undefined }));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "phone",
	useMediaQuery: () => false,
}));
vi.mock("@/lib/api/hooks/use-tool-clients-orpc", () => ({
	useAppsWaiting: () => 0,
}));
vi.mock("./SettingsSearch", () => ({
	useSettingsQuery: () => search.query,
	SettingsSearchBox: () => null,
	SettingsResults: () => null,
}));

const previews = vi.hoisted(() => ({
	data: [] as { id: string; on: boolean }[] | undefined,
	isPending: false,
}));
vi.mock("@/lib/api/hooks/use-previews-orpc", async (real) => ({
	...(await real<object>()),
	usePreviews: () => previews,
}));

describe("the Settings page list", () => {
	it("puts every page under one plain heading, in this order", async () => {
		previews.data = [
			{ id: "groups", on: false },
			{ id: "connected-apps", on: true },
		];
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () => root.render(<SectionList />));
		expect(
			[...container.querySelectorAll("nav section")].map((g) => [
				g.querySelector("h2")?.textContent,
				[...g.querySelectorAll("a")].map((a) => a.textContent),
			]),
		).toEqual([
			[
				"This app",
				[
					"General",
					"Appearance",
					"Notifications",
					"Keyboard shortcuts",
					"Devices",
				],
			],
			[
				"Agents and limits",
				["Agents", "Models", "Permissions", "Connected apps"],
			],
			[
				"Projects and Git",
				[
					"Projects",
					"Runs",
					"Pull requests",
					"Git hosts",
					"Schedules",
					"Browser",
				],
			],
			["Usage and about", ["Usage", "Usage data", "Previews", "About"]],
		]);
		expect(SETTINGS_NAV.flatMap((g) => g.pages)).toEqual(SETTINGS_SECTIONS);
		await act(async () => root.unmount());
		previews.data = [];
	});

	it.each([
		["off", [{ id: "connected-apps", on: false }]],
		["not said yet", undefined],
	])("leaves Connected apps out while its preview is %s", async (_, data) => {
		previews.data = data;
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () => root.render(<SectionList current="general" />));
		expect(
			[...container.querySelectorAll("a")].map((a) => a.textContent),
		).not.toContain("Connected apps");
		expect(
			container.querySelector('[data-testid="settings-nav-apps"]'),
		).toBeNull();
		await act(async () => root.unmount());
		previews.data = [];
	});

	it.each([
		["leaves Previews out while there are none", [], null],
		["leaves Previews out until the server has said", undefined, null],
		[
			"lists Previews once there is one",
			[{ id: "groups", on: false }],
			"Previews",
		],
	])("%s", async (_, data, words) => {
		previews.data = data;
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () => root.render(<SectionList current="general" />));
		expect(
			container.querySelector('[data-testid="settings-nav-previews"]')
				?.textContent ?? null,
		).toBe(words);
		await act(async () => root.unmount());
		previews.data = [];
	});

	const draw = async () => {
		const container = document.createElement("div");
		const root = createRoot(container);
		await act(async () => root.render(<SectionList current="gitHosts" />));
		return {
			link: container.querySelector<HTMLAnchorElement>(
				'[data-testid="settings-nav-gitHosts"]',
			),
			lit: [...container.querySelectorAll("[aria-current]")].map((e) => [
				e.textContent,
				e.getAttribute("aria-current"),
			]),
			done: () => act(async () => root.unmount()),
		};
	};

	it("links Git hosts to its page and marks only it as the open page", async () => {
		search.query = "";
		const list = await draw();
		expect(list.link?.getAttribute("href")).toBe("/settings?tab=gitHosts");
		expect(list.lit).toEqual([["Git hosts", "page"]]);
		await list.done();
	});

	it("marks no page as open while search results stand in its place", async () => {
		search.query = "font";
		const list = await draw();
		expect(list.link?.textContent).toBe("Git hosts");
		expect(list.lit).toEqual([]);
		await list.done();
	});
});
