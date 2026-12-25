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
import { afterEach, expect, it } from "vitest";
import { setListProject } from "@/lib/list-project";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadList } from "./ThreadList";

const at = "2026-11-12T15:15:00.000Z";
const SHOP = "00000000-0000-4000-8000-00000000000a";
const thread = (id: string, repositoryId: string | null, over = {}) => ({
	id,
	status: "running",
	kind: "chat",
	title: `Thread ${id}`,
	subject: repositoryId ? "project" : "none",
	repositoryId,
	section: "working",
	state: { status: "working" },
	startedAt: at,
	createdAt: at,
	updatedAt: at,
	lastActivityAt: at,
	unseen: false,
	...over,
});
const unit = (t: ReturnType<typeof thread>) => ({
	section: t.section,
	threads: [t],
});

afterEach(() => act(() => setListProject(null)));

async function list(pages: (cursor: string | undefined) => unknown, at = "/") {
	localStorage.clear();
	const root = createRootRoute({ component: ThreadList });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: [at] }),
	});
	await router.load();
	const { container } = await renderWithApp(
		<RouterProvider router={router} />,
		{
			api: {
				"threads.feed": ({ query }: ApiRequest) =>
					pages(query.cursor as string | undefined),
				"threads.asks": { asks: [] },
				"settings.harnesses.getHarnesses": { harnesses: [] },
				"settings.harnesses.getSettings": () => new Promise(() => {}),
				"repositories.list": { data: [], total: 0 },
				"sources.hostImages": { enabled: false },
				"operator.whoami": { via: "local", scopes: [], reason: null },
			},
		},
	);
	const q = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const ids = () =>
		[...container.querySelectorAll('[data-testid="thread-row"]')].map((r) =>
			r.getAttribute("data-id"),
		);
	await waitForUi(() => expect(q("thread-list")).not.toBeNull());
	return { q, ids, router };
}

const counts = { needs: 0, working: 3, active: 0, settled: 1, needsThreads: 0 };

it("a list kept to one project finds its threads past the first page, names the project, and its clear brings every thread back", async () => {
	setListProject({ id: SHOP, name: "shop" });
	const { q, ids } = await list((cursor) =>
		cursor === "1"
			? {
					units: [
						unit(thread("late", SHOP)),
						unit(thread("old", SHOP, { section: "settled", settledAt: at })),
					],
					nextCursor: null,
					counts,
				}
			: {
					units: [unit(thread("other", null)), unit(thread("near", SHOP))],
					nextCursor: 1,
					counts,
				},
	);
	await waitForUi(() => expect(ids()).toEqual(["near", "late"]));
	expect(q("thread-section-settled-count")?.textContent).toBe("1");
	expect(q("project-filter-name")?.textContent).toBe("shop");
	await act(async () => q("project-filter-clear")?.click());
	await waitForUi(() =>
		expect(ids().sort()).toEqual(["late", "near", "other"]),
	);
	expect(q("project-filter")).toBeNull();
});

it("a list kept to one project says it is searching until the last page, then that nothing matches", async () => {
	setListProject({ id: SHOP, name: "shop" });
	let answer = () => {};
	const held = new Promise<void>((r) => {
		answer = r;
	});
	const page = (nextCursor: number | null) => ({
		units: [unit(thread(`other${nextCursor}`, null))],
		nextCursor,
		counts,
	});
	const { q } = await list((cursor) =>
		cursor === "1" ? held.then(() => page(null)) : page(1),
	);
	await waitForUi(() =>
		expect(q("threads-empty")?.textContent).toBe("Searching"),
	);
	await act(async () => answer());
	await waitForUi(() =>
		expect(q("threads-empty")?.textContent).toBe("No threads match"),
	);
});

it("Show every thread clears the project and the starter together, from either line", async () => {
	for (const line of ["project-filter", "started-by-filter"]) {
		setListProject({ id: SHOP, name: "shop" });
		const { q, ids, router } = await list(
			() => ({
				units: [unit(thread("near", SHOP)), unit(thread("other", null))],
				nextCursor: null,
				counts,
			}),
			"/?by=near",
		);
		await waitForUi(() => expect(q("project-filter")).not.toBeNull());
		await act(async () => q(`${line}-clear`)?.click());
		await waitForUi(() => expect(ids().sort()).toEqual(["near", "other"]));
		expect(router.state.location.search).toEqual({});
	}
});

it("a list kept to one project says when a page did not load, and Retry finishes the search", async () => {
	setListProject({ id: SHOP, name: "shop" });
	let broken = true;
	const { q, ids } = await list((cursor) => {
		if (cursor !== "1")
			return { units: [unit(thread("other", null))], nextCursor: 1, counts };
		if (broken) throw new Error("dropped");
		return { units: [unit(thread("late", SHOP))], nextCursor: null, counts };
	});
	await waitForUi(() =>
		expect(q("state-problem")?.textContent).toBe(
			"Not every thread was searched.Retry",
		),
	);
	expect(q("threads-empty")?.textContent).toBe("");
	broken = false;
	await act(async () => q("state-problem")?.querySelector("button")?.click());
	await waitForUi(() => expect(ids()).toEqual(["late"]));
	expect(q("state-problem")).toBeNull();
});
