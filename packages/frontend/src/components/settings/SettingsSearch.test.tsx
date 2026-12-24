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
import { describe, expect, it } from "vitest";
import { type ApiMap, renderWithApp } from "@/test/render";
import { api, appList, owner, request } from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { SectionList } from "./SettingsFrame";
import { SettingsResults, SettingsSearchBox } from "./SettingsSearch";

async function search(query: string, routes: ApiMap = {}) {
	const root = createRootRoute();
	const settings = createRoute({
		getParentRoute: () => root,
		path: "/settings",
		component: () => (
			<>
				<SettingsSearchBox query={query} />
				<SettingsResults query={query} />
				<SectionList />
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([settings]),
		history: createMemoryHistory({ initialEntries: [`/settings?q=${query}`] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: api(routes),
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
	return { app, box, results, press };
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

describe("Connected apps in Settings", () => {
	const nav = () =>
		[...document.body.querySelectorAll('[data-testid^="settings-nav-"]')].map(
			(e) => e.getAttribute("data-testid"),
		);
	const found = () =>
		[
			...document.body.querySelectorAll('[data-testid="settings-result"] a'),
		].map((a) => a.textContent);
	const entry = () =>
		document.body.querySelector('[data-testid="settings-nav-apps"]');
	const waits = () =>
		document.body.querySelector('[data-testid="settings-waits"]');

	it("is listed directly after Tools and found by search while enabled", async () => {
		await search("connected apps", {
			"toolClients.manage.list": appList(),
		});
		await waitForUi(() => expect(found()).toContain("Connected apps"));
		expect(nav()[nav().indexOf("settings-nav-tools") + 1]).toBe(
			"settings-nav-apps",
		);
		expect(entry()?.textContent).toBe("Connected apps");
		expect(waits()).toBeNull();
	});

	it.each([
		["not enabled", { "toolClients.manage.list": appList({ enabled: false }) }],
		["for someone who is not the owner", { "operator.whoami": owner(false) }],
	])("is neither listed nor found when %s", async (_, routes: ApiMap) => {
		const s = await search("connected apps", routes);
		await waitForUi(() => {
			expect(s.app.calls).toContain("operator.whoami");
			expect(s.app.queryClient.isFetching()).toBe(0);
		});
		expect(nav()).toContain("settings-nav-tools");
		expect(entry()).toBeNull();
		expect(found()).not.toContain("Connected apps");
	});

	it("shows how many requests are asking, not the allowed ones", async () => {
		await search("", {
			"toolClients.manage.list": appList({
				requests: [
					request(),
					request({ id: "req-2" }),
					request({ id: "req-3", state: "allowed" }),
				],
			}),
		});
		await waitForUi(() => expect(waits()?.firstChild?.textContent).toBe("2"));
		expect(entry()?.contains(waits())).toBe(true);
	});
});
