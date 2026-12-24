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
import { expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { SettingsResults, SettingsSearchBox } from "./SettingsSearch";

async function search(query: string) {
	const root = createRootRoute();
	const settings = createRoute({
		getParentRoute: () => root,
		path: "/settings",
		component: () => (
			<>
				<SettingsSearchBox query={query} />
				<SettingsResults query={query} />
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([settings]),
		history: createMemoryHistory({ initialEntries: [`/settings?q=${query}`] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: { "previews.list": [] },
	});
	await act(async () => {
		await router.load();
	});
	const box = app.container.querySelector<HTMLInputElement>(
		'[data-testid="settings-search"]',
	);
	const results = app.container.querySelectorAll<HTMLAnchorElement>(
		'[data-testid="settings-result"] a',
	);
	const press = (key: string) =>
		act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
			);
		});
	return { box, results, press };
}

it("ArrowDown goes from the box through the results, and ArrowUp comes back to the box", async () => {
	const s = await search("branch");
	s.box?.focus();
	expect(document.activeElement).toBe(s.box);
	await s.press("ArrowDown");
	expect(document.activeElement).toBe(s.results[0]);
	await s.press("ArrowDown");
	expect(document.activeElement).toBe(s.results[1]);
	await s.press("ArrowUp");
	expect(document.activeElement).toBe(s.results[0]);
	await s.press("ArrowUp");
	expect(document.activeElement).toBe(s.box);
});

it("the box names the results it controls only while they are on the page", async () => {
	const { box } = await search("branch");
	expect(box?.getAttribute("aria-controls")).toBe("settings-results");
	const empty = await search("");
	expect(empty.box?.getAttribute("aria-label")).toBe("Search settings");
	expect(empty.box?.hasAttribute("aria-controls")).toBe(false);
});
