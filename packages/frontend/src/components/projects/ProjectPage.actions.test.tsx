// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { setListProject, useListProject } from "@/lib/list-project";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ProjectPage } from "./ProjectPage";

vi.mock("@/components/settings/SourceDisplaySettings", () => ({
	PrDefaults: () => null,
}));
vi.mock("./ProjectIdentity", () => ({
	ProjectIdentity: () => null,
	RemoveProjectSection: () => null,
}));
vi.mock("./ProjectSettings", () => ({ ProjectSettingsSection: () => null }));
vi.mock("./ProjectRepositories", () => ({ ProjectRepositories: () => null }));
vi.mock("./RemoveProject", () => ({ RemoveProject: () => null }));

const ID = "00000000-0000-4000-8000-000000000001";

function ListOf() {
	const kept = useListProject();
	return <p data-testid="list-of">{kept ? `${kept.id} ${kept.name}` : ""}</p>;
}

async function page(missing: boolean) {
	const root = createRootRoute();
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({
				getParentRoute: () => root,
				path: "/projects/$id",
				component: () => <ProjectPage id={ID} />,
			}),
			createRoute({
				getParentRoute: () => root,
				path: "/new",
				component: ListOf,
			}),
		]),
		history: createMemoryHistory({ initialEntries: [`/projects/${ID}`] }),
	});
	await router.load();
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"repositories.get": {
				id: ID,
				fullName: "shop",
				url: "C:/work/shop",
				subPath: null,
				iconUrl: null,
				sourceKind: "folder",
				plain: false,
				missing,
				services: [],
				syncError: null,
				syncBranch: "main",
				syncHead: null,
			},
			"sources.gitAccess": {
				state: "local",
				host: null,
				account: null,
				via: null,
				fix: null,
			},
			// The settings section is not drawn here, so its read may stay open.
			"projectSettings.get": () => new Promise(() => {}),
			"repositories.runBase": { branch: "main", head: null },
			"repositories.list": { data: [], total: 0 },
			"sources.hostImages": { enabled: false },
			"operator.whoami": { via: "local", scopes: [], reason: null },
		},
	});
	const byId = (id: string) =>
		app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	await waitForUi(() => expect(byId("project-name")?.textContent).toBe("shop"));
	return { ...app, router, byId };
}

afterEach(() => act(() => setListProject(null)));

const actions = (header: HTMLElement | null) =>
	[...(header?.querySelectorAll("[data-testid^=project-go]") ?? [])].map(
		(a) => a.textContent,
	);

it("a project's page has no message box or thread list, and its header offers New thread and Threads", async () => {
	const p = await page(false);
	expect(p.byId("composer-input")).toBeNull();
	expect(p.byId("project-threads")).toBeNull();
	expect(actions(p.byId("page-header"))).toEqual(["Threads", "New thread"]);
});

it("New thread on a project's page opens New thread with that project picked", async () => {
	const p = await page(false);
	await act(async () => p.byId("project-go-new")?.click());
	await waitForUi(() => expect(p.router.state.location.pathname).toBe("/new"));
	expect(p.router.state.location.search).toEqual({ project: ID });
	expect(p.byId("list-of")?.textContent).toBe("");
});

it("Threads on a project's page keeps the thread list to that project", async () => {
	const p = await page(false);
	await act(async () => p.byId("project-go-threads")?.click());
	await waitForUi(() =>
		expect(p.byId("list-of")?.textContent).toBe(`${ID} shop`),
	);
	expect(p.router.state.location.pathname).toBe("/new");
	expect(p.router.state.location.search).toEqual({ project: ID });
});

it("a project whose folder is gone offers its Threads but no New thread", async () => {
	const p = await page(true);
	await waitForUi(() =>
		expect(actions(p.byId("page-header"))).toEqual(["Threads"]),
	);
});
