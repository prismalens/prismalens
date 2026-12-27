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
import { expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { AddProjectDialog } from "./AddProjectDialog";

const at = (id: string) =>
	document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const change = () =>
	[...document.body.querySelectorAll<HTMLElement>("a, button")].find(
		(e) => e.textContent === "Change account",
	);

/** The Add dialog open on GitHub's repositories, signed in through its own tool. */
async function openGitHub(stored: object[]) {
	const root = createRootRoute();
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({
				getParentRoute: () => root,
				path: "/",
				component: () => (
					<AddProjectDialog open onOpenChange={vi.fn()} onChoose={vi.fn()} />
				),
			}),
			createRoute({
				getParentRoute: () => root,
				path: "/settings",
				component: () => <h1>Settings</h1>,
			}),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"sources.gitHosts": [
				{
					host: "github.com",
					access: { state: "ready", account: "octocat", via: "gh" },
					order: [],
					stored,
					env: null,
					machine: null,
					ambiguous: false,
					unpinnedRepos: [],
				},
			],
			"sources.hostRepositories": {
				credential: "resolved",
				repositories: [],
				hasMore: false,
			},
			"sources.hostImages": { enabled: false },
			"repositories.list": { data: [], total: 0 },
			"repositories.pickFolderAvailable": { available: false },
			"repositories.browseFolders": {
				ok: true,
				path: "/home/u",
				parent: null,
				git: false,
				entries: [],
				truncated: false,
			},
			"operator.whoami": {
				via: "local",
				scopes: ["admin:access"],
				reason: null,
			},
		},
	});
	const at = (id: string) =>
		document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	await waitForUi(() => expect(at("add-project-row-github")).not.toBeNull());
	await waitForUi(() => expect(at("add-project-row-github")).not.toBeNull());
	// A tile picks on its way down.
	await act(async () => {
		at("add-project-row-github")?.dispatchEvent(
			new MouseEvent("mousedown", { bubbles: true, button: 0 }),
		);
	});
	// A tile picks on its way down.
	await act(async () => {
		at("add-project-row-github")?.dispatchEvent(
			new MouseEvent("mousedown", { bubbles: true, button: 0 }),
		);
	});
	await waitForUi(() => expect(change()).toBeDefined());
	return router;
}

it("opens the token dialog over the Add dialog from Change account when no token is saved", async () => {
	const router = await openGitHub([]);
	expect(at("source-token-page")).toBeNull();

	await act(async () => change()?.click());

	await waitForUi(() => expect(at("source-token-page")).not.toBeNull());
	expect(router.state.location.pathname).toBe("/");
	expect(at("add-project-dialog")).not.toBeNull();
});

it("follows Change account from the Add dialog to the Git hosts settings when a token is saved", async () => {
	const router = await openGitHub([
		{
			connectionId: "conn-github",
			label: "Token",
			fingerprint: "fp",
			status: "ACTIVE",
			testedAt: "2026-11-01T00:00:00Z",
		},
	]);

	await act(async () => change()?.click());

	await waitForUi(() =>
		expect(router.state.location.pathname).toBe("/settings"),
	);
	expect(router.state.location.search).toEqual({ tab: "gitHosts" });
	await waitForUi(() => expect(at("add-project-dialog")).toBeNull());
});
