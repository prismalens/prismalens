// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from ".";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
	search: {} as Record<string, unknown>,
}));

vi.mock("@tanstack/react-router", async (real) => ({
	...(await real<object>()),
	useSearch: () => h.search,
	useNavigate: () => vi.fn(),
	Link: ({ children, to, ...props }: { children?: ReactNode; to: string }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		integrations: { key: () => ["integrations"] },
		settings: { key: () => ["settings"] },
	},
}));
vi.mock("@/lib/api/live-refresh", () => ({
	useLiveRefreshInterval: () => false,
}));
const previews = vi.hoisted(() => ({
	data: [] as { id: string; on: boolean }[] | undefined,
	status: "success",
	fetchStatus: "idle",
	errorUpdateCount: 0,
	refetch: () => {},
}));
vi.mock("@/lib/api/hooks/use-previews-orpc", async (real) => ({
	...(await real<object>()),
	usePreviews: () => previews,
}));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "phone",
	useMediaQuery: () => false,
}));
vi.mock("@/components/settings/SettingsSearch", () => ({
	useSettingsQuery: () => "",
	SettingsResults: () => null,
	SettingsSearchBox: () => null,
}));
vi.mock("@/components/settings/SettingsFrame", async (real) => ({
	...(await real<object>()),
	SettingsFrame: ({
		title,
		children,
	}: {
		title: string;
		children?: ReactNode;
	}) => <div data-page={title}>{children}</div>,
}));
vi.mock("@/components/settings/GeneralSettings", () => ({
	GeneralSettings: () => <div data-testid="general-page" />,
}));
vi.mock("@/components/settings/PreviewsSettings", () => ({
	PreviewsSettings: () => <div data-testid="previews-page" />,
}));
vi.mock("@/components/apps/ConnectedApps", () => ({
	ConnectedApps: ({ app }: { app?: string }) => (
		<div data-testid="apps-page" data-app={String(app)} />
	),
}));
vi.mock("@/lib/api/hooks/use-tool-clients-orpc", () => ({
	useAppsWaiting: () => 0,
}));
vi.mock("@/components/projects/AddProjectFlow", () => ({
	AddProjectFlow: () => <div data-testid="add-project-dialog" />,
}));
vi.mock("@/lib/api/hooks/use-repositories-orpc", () => {
	const useRepositories = () => ({
		data: {
			data: [
				{
					id: "p1",
					fullName: "shop",
					url: "C:/work/shop",
					subPath: null,
					iconUrl: null,
					syncBranch: null,
				},
			],
		},
		isLoading: false,
		isPending: false,
		failure: null,
		settled: true,
	});
	return { useRepositories, useAllRepositories: useRepositories };
});
vi.mock("@/components/shared/ProjectMarkView", () => ({
	ProjectMarkView: () => null,
}));
vi.mock("@/components/projects/use-open-project", () => ({
	useOpenProject: () => undefined,
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ operates: true, managesPairing: true }),
}));
vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useHostImages: () => false,
}));
vi.mock("@/lib/api/hooks/use-project-settings-orpc", async (real) => ({
	...(await real<object>()),
	useProjectActivity: () => ({ data: { projects: [] }, isLoading: false }),
	useLocateProject: () => ({ mutate: () => {}, isPending: false }),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
});

const page = async (search: Record<string, unknown>) => {
	h.search = search;
	const Page = Route.options.component as ComponentType;
	await act(async () => root.render(<Page />));
	// The page's code loads on first use.
	await act(async () => {
		await vi.dynamicImportSettled();
	});
};
const dialog = () => host.querySelector('[data-testid="add-project-dialog"]');

describe("Settings › Projects and the add search", () => {
	it("opens Add project for add: true", async () => {
		await page({ tab: "projects", add: true });
		expect(host.querySelector('[data-testid="projects-page"]')).not.toBeNull();
		expect(dialog()).not.toBeNull();
	});

	it.each([
		["a raw add=0", "0"],
		["a raw add=false", "false"],
		["a raw add=1 the router did not validate", "1"],
	])("never opens Add project for %s", async (_, add) => {
		await page({ tab: "projects", add });
		expect(host.querySelector('[data-testid="projects-page"]')).not.toBeNull();
		expect(dialog()).toBeNull();
	});

	it("keeps Add project shut with no add at all", async () => {
		await page({ tab: "projects" });
		expect(host.querySelector('[data-testid="projects-page"]')).not.toBeNull();
		expect(dialog()).toBeNull();
	});
});

it("opens each page in a scroller of its own, so none starts where the last one was scrolled to", async () => {
	const scroller = () => host.querySelector("[data-page]");
	await page({ tab: "projects" });
	const first = scroller();
	expect(first?.getAttribute("data-page")).toBe("Projects");
	await page({ tab: "general" });
	expect(scroller()?.getAttribute("data-page")).toBe("General");
	expect(scroller()).not.toBe(first);
});

describe("the address of Settings, Previews", () => {
	const shown = () => [
		host.querySelector("[data-page]")?.getAttribute("data-page"),
		["general-page", "previews-page"].filter((id) =>
			host.querySelector(`[data-testid="${id}"]`),
		),
	];
	it.each([
		[
			"opens it when there is one",
			[{ id: "groups", on: false }],
			"success",
			["Previews", ["previews-page"]],
		],
		[
			"opens General when there are none",
			[],
			"success",
			["General", ["general-page"]],
		],
		[
			"waits, without its page, until the server has said",
			undefined,
			"pending",
			["Previews", []],
		],
		[
			"opens it when the list didn't load, to say so",
			undefined,
			"error",
			["Previews", ["previews-page"]],
		],
	])("%s", async (_, data, status, want) => {
		Object.assign(previews, {
			data,
			status,
			fetchStatus: status === "pending" ? "fetching" : "idle",
		});
		await page({ tab: "previews" });
		expect(shown()).toEqual(want);
		Object.assign(previews, { data: [], status: "success" });
	});
});

describe("the address of Settings, Connected apps", () => {
	it.each([
		[
			"opens General while its preview is off",
			false,
			"General",
			"general-page",
		],
		["opens it while its preview is on", true, "Connected apps", "apps-page"],
	])("%s", async (_, on, title, shown) => {
		Object.assign(previews, { data: [{ id: "connected-apps", on }] });
		await page({ tab: "apps" });
		expect(host.querySelector("[data-page]")?.getAttribute("data-page")).toBe(
			title,
		);
		expect(
			["general-page", "apps-page"].filter((id) =>
				host.querySelector(`[data-testid="${id}"]`),
			),
		).toEqual([shown]);
		Object.assign(previews, { data: [] });
	});

	it("hands the page the app its address names", async () => {
		Object.assign(previews, { data: [{ id: "connected-apps", on: true }] });
		await page({ tab: "apps", app: "app-1" });
		expect(
			host.querySelector('[data-testid="apps-page"]')?.getAttribute("data-app"),
		).toBe("app-1");
		Object.assign(previews, { data: [] });
	});
});
