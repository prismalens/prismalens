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
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { type MenuThread, ThreadMenu } from "./ThreadMenu";

const thread = (over: Partial<MenuThread>): MenuThread => ({
	id: "t-1",
	title: "Thread",
	status: "completed",
	incidentId: null,
	scheduleId: null,
	repositoryId: null,
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
	...over,
});

/** The menu on a page of a memory router that also knows a project's page, so a click really navigates. */
async function openMenu(t: MenuThread, where: "row" | "header") {
	const root = createRootRoute();
	const home = createRoute({
		getParentRoute: () => root,
		path: "/",
		component: () => <ThreadMenu thread={t} where={where} defaultOpen />,
	});
	const projectPage = createRoute({
		getParentRoute: () => root,
		path: "/projects/$id",
		component: () => null,
	});
	const router = createRouter({
		routeTree: root.addChildren([home, projectPage]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"operator.whoami": {
				via: "local",
				scopes: ["admin:access"],
				reason: null,
			},
		},
	});
	const items = () =>
		Array.from(
			document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
		);
	const labels = () => items().map((i) => i.textContent ?? "");
	await vi.waitFor(async () => {
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(app.queryClient.isFetching()).toBe(0);
		expect(labels().filter((l) => l.startsWith("Rename"))).toHaveLength(1);
	});
	const find = (label: string) =>
		items().find((i) => i.textContent === label) ?? null;
	return { labels, find, router };
}

describe.each(["row", "header"] as const)("the thread's %s menu", (where) => {
	it.each([
		["a thread started by hand", null],
		["a thread a schedule started", "s-1"],
	])(
		'offers "Project settings" on %s and goes to the project\'s settings',
		async (_, scheduleId) => {
			const menu = await openMenu(
				thread({ repositoryId: "repo-1", scheduleId }),
				where,
			);
			const item = menu.find("Project settings");
			expect(item?.textContent).toBe("Project settings");
			await act(async () => item?.click());
			await vi.waitFor(() =>
				expect([
					menu.router.state.location.pathname,
					menu.router.state.location.hash,
				]).toEqual(["/projects/repo-1", "project-settings"]),
			);
		},
	);

	it('offers no "Project settings" on a thread without a project', async () => {
		const menu = await openMenu(thread({ repositoryId: null }), where);
		expect(menu.labels().filter((l) => l === "Project settings")).toEqual([]);
	});

	it('offers no "Remove project"', async () => {
		const menu = await openMenu(thread({ repositoryId: "repo-1" }), where);
		expect(menu.labels().filter((l) => l === "Project settings")).toEqual([
			"Project settings",
		]);
		expect(menu.labels().filter((l) => /remove/i.test(l))).toEqual([]);
	});
});
