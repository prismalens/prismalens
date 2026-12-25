// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Preview } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { type ApiFn, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SettingsResults, SettingsSearchBox } from "./SettingsSearch";

async function search(query: string, list: ApiFn = () => []) {
	const root = createRootRoute();
	const settings = createRoute({
		getParentRoute: () => root,
		path: "/settings",
		component: () => (
			<>
				<SettingsSearchBox query={query} />
				{query && <SettingsResults query={query} />}
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([settings]),
		history: createMemoryHistory({ initialEntries: ["/settings"] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />, {
		api: { "previews.list": list },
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
	expect(document.getElementById("settings-results")).not.toBeNull();
	const empty = await search("");
	expect(empty.results).toHaveLength(0);
	expect(empty.box?.getAttribute("aria-label")).toBe("Search settings");
	expect(empty.box?.hasAttribute("aria-controls")).toBe(false);
});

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
		await search(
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
		await search("nonexistingwordxyz", () => [GROUPS]);
		await waitForUi(() =>
			expect(seen()).toEqual({ results: 0, loading: 0, none: 1, problem: [] }),
		);
	});

	it("says the previews didn't load, and Retry finds them", async () => {
		let down = true;
		await search("colonnades", () => {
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
		await search("keyboard shortcut model list", () => {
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
