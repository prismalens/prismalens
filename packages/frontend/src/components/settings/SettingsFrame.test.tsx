// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
	navOf,
	SETTINGS_NAV,
	SETTINGS_SECTIONS,
	SettingsFrame,
} from "./SettingsFrame";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		search,
		to,
		children,
		...rest
	}: {
		search?: { tab?: string };
		to: string;
		children?: React.ReactNode;
	}) => (
		<a href={`${to}?tab=${search?.tab ?? ""}`} {...rest}>
			{children}
		</a>
	),
	useLocation: () => "",
	useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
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
vi.mock("./SettingsSearch", () => ({
	useSettingsQuery: () => "",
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

describe("SETTINGS_SECTIONS (case 1)", () => {
	it("lists the settings pages in navigation order", () => {
		expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual([
			"General",
			"Projects",
			"Pull requests",
			"Triggers",
			"Models",
			"Permissions",
			"Agent-started threads",
			"Agents",
			"Appearance",
			"Notifications",
			"Keyboard shortcuts",
			"Browser",
			"Usage",
			"Runs",
			"Git hosts",
			"Devices",
			"Usage data",
			"Previews",
			"About",
		]);
		expect(SETTINGS_SECTIONS.map((s) => s.tab)).toEqual([
			"general",
			"projects",
			"pullRequests",
			"triggers",
			"models",
			"permissions",
			"organizer",
			"agent",
			"appearance",
			"notifications",
			"shortcuts",
			"browser",
			"usage",
			"runs",
			"gitHosts",
			"devices",
			"telemetry",
			"previews",
			"about",
		]);
	});
});

describe("the folded settings list (#1101 cat 18)", () => {
	it("lists thirteen entries beside each page, and Previews before About", () => {
		expect(SETTINGS_NAV.map((n) => n.label)).toEqual([
			"General",
			"Projects",
			"Pull requests",
			"Triggers",
			"Agents",
			"Models",
			"Appearance",
			"Shortcuts",
			"Notifications",
			"Browser",
			"Usage",
			"Git hosts",
			"Previews",
			"About",
		]);
	});

	it("keeps every page reachable under exactly one entry", () => {
		const pages = SETTINGS_NAV.flatMap((n) => n.pages ?? [n.tab]);
		expect(pages.sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.tab).sort());
	});

	it("gives Projects, Pull requests and Triggers their own entries, with no pages under them", () => {
		expect(navOf("projects")?.label).toBe("Projects");
		expect(navOf("pullRequests")?.label).toBe("Pull requests");
		expect(navOf("pullRequests")?.pages).toBeUndefined();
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

describe("the rendered Settings list", () => {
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
		await act(async () =>
			root.render(
				<SettingsFrame section="general" title="General">
					<p>body</p>
				</SettingsFrame>,
			),
		);
		expect(
			container.querySelector('[data-testid="settings-nav-previews"]')
				?.textContent ?? null,
		).toBe(words);
		await act(async () => root.unmount());
		previews.data = [];
	});

	it("links the Git hosts entry to the gitHosts page and marks it current there", async () => {
		(
			globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
		).IS_REACT_ACT_ENVIRONMENT = true;
		const container = document.createElement("div");
		document.body.appendChild(container);
		const root = createRoot(container);
		await act(async () =>
			root.render(
				<SettingsFrame section="gitHosts" title="Git hosts">
					<p>body</p>
				</SettingsFrame>,
			),
		);
		const link = container.querySelector<HTMLAnchorElement>(
			'[data-testid="settings-nav-gitHosts"]',
		);
		expect(link?.textContent).toBe("Git hosts");
		expect(link?.getAttribute("href")).toBe("/settings?tab=gitHosts");
		expect(link?.getAttribute("aria-current")).toBe("page");
		expect(
			container
				.querySelector('[data-testid="settings-nav-general"]')
				?.getAttribute("aria-current"),
		).toBeNull();
		await act(async () => root.unmount());
		container.remove();
	});
});
