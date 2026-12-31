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
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
import { PagesColumn } from "./PagesColumn";

const list = vi.hoisted(() => ({
	waiting: [] as string[],
	/** Threads past the first page that wait for an answer. */
	unread: [] as string[],
	asks: 0,
	failed: false,
	more: vi.fn(),
}));
vi.mock("@/components/shell/ThreadList", () => ({
	useThreadListModel: () => ({
		model: {
			needsCount: list.waiting.length + list.unread.length,
			asksCount: list.asks,
			needs: list.waiting.map((id) => ({
				thread: { id },
				info: { status: id.startsWith("look") ? "failed" : "approval" },
			})),
		},
		feed: {
			hasNextPage: list.unread.length > 0,
			isFetching: false,
			isError: list.failed,
			fetchNextPage: list.more,
		},
	}),
}));

vi.mock("@/lib/api/hooks/use-tool-clients-orpc", () => ({
	useAppsWaiting: () => 0,
}));

const previews = vi.hoisted(() => ({
	data: [] as { id: string; on: boolean }[],
	status: "success",
	fetchStatus: "idle",
	errorUpdateCount: 0,
	refetch: () => {},
}));
vi.mock("@/lib/api/hooks/use-previews-orpc", async (real) => ({
	...(await real<object>()),
	usePreviews: () => previews,
}));

beforeEach(() => {
	list.waiting = [];
	list.unread = [];
	list.asks = 0;
	list.failed = false;
	list.more.mockReset();
	previews.data = [];
});

async function column(url: string) {
	const root = createRootRoute({ component: PagesColumn });
	const router = createRouter({
		routeTree: root.addChildren(
			["/settings", "/projects/$id", "/schedules/$id", "/threads/$id"].map(
				(path) => createRoute({ getParentRoute: () => root, path }),
			),
		),
		history: createMemoryHistory({ initialEntries: [url] }),
	});
	const app = await renderWithApp(<RouterProvider router={router} />);
	await act(async () => {
		await router.load();
	});
	const lit = () =>
		Array.from(app.container.querySelectorAll('[aria-current="page"]'), (el) =>
			el.getAttribute("data-testid"),
		);
	const needs = () =>
		app.container.querySelector('[data-testid="pages-needs"]');
	const back = () => app.container.querySelector('[data-testid="pages-back"]');
	return { lit, needs, back };
}

describe("the managing pages' column", () => {
	it("links the waiting count to the first waiting thread and says what the count is made of", async () => {
		list.waiting = ["t-first", "t-second", "t-third"];
		list.asks = 2;
		const c = await column("/settings");
		expect(c.needs()?.getAttribute("href")).toBe("/threads/t-first");
		expect(c.needs()?.getAttribute("aria-label")).toBe(
			"2 to answer, 1 needs a look, open the first",
		);
	});

	it("reads on past threads that only want a look, opens none of them, and links the one to answer once it has it", async () => {
		list.waiting = ["look-1", "look-2"];
		list.unread = ["t-ask"];
		list.asks = 1;
		const early = await column("/settings");
		expect(list.more).toHaveBeenCalledTimes(1);
		expect(early.needs()?.textContent).toContain("3");
		expect(early.needs()?.tagName).toBe("SPAN");
		expect(early.needs()?.getAttribute("aria-label")).toBe(
			"1 to answer, 2 need a look",
		);
		list.waiting = ["look-1", "look-2", "t-ask"];
		list.unread = [];
		const c = await column("/settings");
		expect(c.needs()?.getAttribute("href")).toBe("/threads/t-ask");
		expect(list.more).toHaveBeenCalledTimes(1);
	});

	it("opens nothing when the page that holds the thread to answer did not load", async () => {
		list.waiting = ["look-1", "look-2"];
		list.unread = ["t-ask"];
		list.asks = 1;
		list.failed = true;
		const c = await column("/settings");
		expect(c.needs()?.tagName).toBe("SPAN");
		expect(c.needs()?.getAttribute("aria-label")).toBe(
			"1 to answer, 2 need a look",
		);
		expect(list.more).not.toHaveBeenCalled();
	});

	it("shows no waiting count when nothing waits", async () => {
		const c = await column("/settings");
		expect(c.back()?.textContent).toBe("Back");
		expect(c.needs()).toBeNull();
	});

	it.each([
		["a project", "/projects/x", "settings-nav-projects"],
		["a schedule", "/schedules/x", "settings-nav-triggers"],
		["Settings with no page named", "/settings", "settings-nav-general"],
	])("lights only one page on %s", async (_, url, only) => {
		const c = await column(url);
		expect(c.lit()).toEqual([only]);
	});

	it.each([
		["Previews while there is one", [{ id: "groups", on: false }], "previews"],
		["General, which opens instead, while there are none", [], "general"],
	])("lights %s at the address of Previews", async (_, data, page) => {
		previews.data = data;
		const c = await column("/settings?tab=previews");
		expect(c.lit()).toEqual([`settings-nav-${page}`]);
	});
});
