// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/wire";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import { type ApiFn, type ApiMap, renderWithApp } from "@/test/render";
import { api, appList, owner, previews, request } from "@/test/tool-clients";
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
	/** The Connected apps results, and any other that opens its page: each as the page it opens and its name. */
	const found = () =>
		[
			...document.body.querySelectorAll<HTMLAnchorElement>(
				'[data-testid="settings-result"] a',
			),
		]
			.map((a) => [
				new URL(a.getAttribute("href") ?? "", "http://x").searchParams.get(
					"tab",
				),
				a.textContent,
			])
			.filter(([tab, name]) => tab === "apps" || name === "Connected apps");
	const PAGE = ["apps", "Connected apps"];
	/** The preview's own switch, listed whether it is on or off. */
	const SWITCH = ["previews", "Connected apps"];
	const entry = () =>
		document.body.querySelector('[data-testid="settings-nav-apps"]');
	const waits = () =>
		document.body.querySelector('[data-testid="settings-waits"]');

	const count = () => waits()?.firstChild?.textContent ?? null;
	const listReads = (calls: string[]) =>
		calls.filter((c) => c === "toolClients.manage.list").length;
	const asking = () =>
		appList({
			requests: [
				request(),
				request({ id: "req-2" }),
				request({ id: "req-3", state: "allowed" }),
			],
		});

	/** Waits until what decides the entry has answered; before that, absence proves nothing. */
	const answered = (s: Awaited<ReturnType<typeof search>>) =>
		waitForUi(() => {
			expect(s.app.calls).toContain("operator.whoami");
			expect(s.app.calls).toContain("previews.list");
			expect(s.app.queryClient.isFetching()).toBe(0);
		});

	it("is listed directly after Permissions and found by search while the preview is on", async () => {
		await search("connected apps");
		await waitForUi(() => expect(found()).toEqual([PAGE, SWITCH]));
		expect(nav()[nav().indexOf("settings-nav-permissions") + 1]).toBe(
			"settings-nav-apps",
		);
		expect(entry()?.textContent).toBe("Connected apps");
		expect(waits()).toBeNull();
	});

	it("shows how many requests are asking, not the allowed ones", async () => {
		await search("", { "toolClients.manage.list": asking() });
		await waitForUi(() => expect(count()).toBe("2"));
		expect(entry()?.contains(waits())).toBe(true);
	});

	it.each([
		["the preview is off", { "previews.list": previews(false) }, [SWITCH]],
		[
			"the previews can't be read",
			{
				"previews.list": () => {
					throw new Error("no previews");
				},
			},
			[],
		],
	])(
		"is not listed or found, shows no count and never asks for the list when %s",
		async (_, routes: ApiMap, results: string[][]) => {
			const s = await search("connected apps", {
				"toolClients.manage.list": asking(),
				...routes,
			});
			await answered(s);
			expect(nav()).toContain("settings-nav-permissions");
			expect(entry()).toBeNull();
			expect(found()).toEqual(results);
			expect(waits()).toBeNull();
			expect(s.app.calls).not.toContain("toolClients.manage.list");
		},
	);

	it("comes and goes with the preview on one page, its count with it", async () => {
		let on = false;
		const s = await search("connected apps", {
			"previews.list": () => previews(on),
			"toolClients.manage.list": asking(),
		});
		const turn = async (to: boolean) => {
			on = to;
			await act(async () => {
				await s.app.queryClient.invalidateQueries({
					queryKey: orpc.previews.key(),
				});
			});
		};
		await answered(s);
		expect([entry(), count()]).toEqual([null, null]);
		expect(found()).toEqual([SWITCH]);
		expect(listReads(s.app.calls)).toBe(0);

		await turn(true);
		await waitForUi(() => expect(count()).toBe("2"));
		expect(entry()?.contains(waits())).toBe(true);
		expect(found()).toEqual([PAGE, SWITCH]);
		expect(listReads(s.app.calls)).toBe(1);

		await turn(false);
		await waitForUi(() => expect(entry()).toBeNull());
		expect(waits()).toBeNull();
		expect(found()).toEqual([SWITCH]);
		await act(async () => {
			await s.app.queryClient.invalidateQueries({
				queryKey: orpc.toolClients.key(),
			});
		});
		expect(listReads(s.app.calls)).toBe(1);
	});

	it("is listed and found for someone who is not the owner, and never asks for the list", async () => {
		const s = await search("connected apps", {
			"operator.whoami": owner(false),
			"toolClients.manage.list": asking(),
		});
		await answered(s);
		await waitForUi(() => expect(found()).toEqual([PAGE, SWITCH]));
		expect(entry()?.textContent).toBe("Connected apps");
		expect(waits()).toBeNull();
		expect(s.app.calls).not.toContain("toolClients.manage.list");
	});
});

/** The search with only the previews' own answer said. */
const searchWith = (query: string, list: ApiFn) =>
	search(query, { "previews.list": list });

const GROUPS: Preview = {
	id: "groups",
	label: "Groups",
	sentence: "Sort threads into colonnades.",
	on: false,
	problem: null,
	turnedOff: { says: "Your data stays.", stopsWork: false },
	issue: null,
};
const all = (id: string) =>
	Array.from(document.querySelectorAll(`[data-testid="${id}"]`));
const seen = () => ({
	results: all("settings-result").length,
	loading: all("state-loading").length,
	none: all("settings-no-results").length,
	problem: all("state-problem").map((e) => e.textContent),
});
const FAILED = "Previews didn't load, so they aren't in these results.Retry";

describe("Settings search, with the previews still to come", () => {
	it("says it is loading before it says nothing matches", async () => {
		let answer = (_: Preview[]) => {};
		await searchWith(
			"colonnades",
			() =>
				new Promise<Preview[]>((done) => {
					answer = done;
				}),
		);
		expect(seen()).toEqual({ results: 0, loading: 1, none: 0, problem: [] });
		await act(async () => answer([GROUPS]));
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 1, loading: 0, none: 0, problem: [] }),
		);
	});

	it("says nothing matches once the list is in", async () => {
		await searchWith("nonexistingwordxyz", () => [GROUPS]);
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 0, loading: 0, none: 1, problem: [] }),
		);
	});

	it("says the previews didn't load, and Retry finds them", async () => {
		let down = true;
		await searchWith("colonnades", () => {
			if (down) throw new Error("down");
			return [GROUPS];
		});
		await waitForUi(() =>
			expect(seen()).toEqual({
				results: 0,
				loading: 0,
				none: 0,
				problem: [FAILED],
			}),
		);
		down = false;
		await act(async () =>
			document
				.querySelector<HTMLButtonElement>(
					'[data-testid="state-problem"] button',
				)
				?.click(),
		);
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 1, loading: 0, none: 0, problem: [] }),
		);
	});

	it("keeps the settings it found when the previews didn't load", async () => {
		await searchWith("keyboard shortcut model list", () => {
			throw new Error("down");
		});
		await waitForUi(() =>
			expect(seen()).toEqual({
				results: 1,
				loading: 0,
				none: 0,
				problem: [FAILED],
			}),
		);
	});
});
