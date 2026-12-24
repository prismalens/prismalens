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
import { ThreadList } from "./ThreadList";

const at = "2026-11-12T15:15:00.000Z";
const thread = (id: string, title: string, startedBy?: object) => ({
	id,
	status: "running",
	kind: "chat",
	title,
	subject: "none",
	section: "working",
	state: { status: "working" },
	startedAt: at,
	createdAt: at,
	updatedAt: at,
	lastActivityAt: at,
	unseen: false,
	...(startedBy ? { startedBy } : {}),
});

it("a list kept to one thread's children names that thread, and its clear brings every thread back", async () => {
	localStorage.clear();
	const root = createRootRoute({ component: ThreadList });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/?by=starter"] }),
	});
	await router.load();
	const { container, acknowledgeUnmocked } = await renderWithApp(
		<RouterProvider router={router} />,
		{
			api: {
				"threads.feed": {
					units: [
						{
							section: "working",
							threads: [thread("other", "Bisect the deploy")],
						},
						{
							section: "working",
							threads: [
								thread("child", "Read the logs", {
									id: "starter",
									title: "Plan the week",
									via: "agent",
								}),
							],
						},
					],
					nextCursor: null,
					counts: {
						needs: 0,
						working: 2,
						active: 0,
						settled: 0,
						needsThreads: 0,
					},
				},
				"threads.asks": { asks: [] },
			},
		},
	);
	const q = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const ids = () =>
		[...container.querySelectorAll('[data-testid="thread-row"]')].map((r) =>
			r.getAttribute("data-id"),
		);
	await waitForUi(() => expect(ids()).toEqual(["child"]));
	expect(q("started-by-filter")?.textContent).toBe("Plan the week");
	await act(async () => q("started-by-filter-clear")?.click());
	await waitForUi(() => expect(ids().sort()).toEqual(["child", "other"]));
	expect(router.state.location.search).toEqual({});
	expect(q("started-by-filter")).toBeNull();
	acknowledgeUnmocked();
});
