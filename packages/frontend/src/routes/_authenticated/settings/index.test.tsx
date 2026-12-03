// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "./index";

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
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		integrations: { key: () => ["integrations"] },
		settings: { key: () => ["settings"] },
	},
}));
vi.mock("@/lib/api/hooks/use-sources-orpc", () => ({
	useSourcesOverview: () => ({ data: undefined }),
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
	SettingsFrame: ({ children }: { children?: ReactNode }) => <>{children}</>,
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
vi.mock("@/components/shared/ProjectMark", () => ({ ProjectMark: () => null }));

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
