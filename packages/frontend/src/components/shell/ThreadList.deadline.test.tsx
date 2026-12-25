// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FAILURE_NEEDS_MS } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { expect, it } from "vitest";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadList } from "./ThreadList";

it("drops a failure already seen from what needs you as it turns a day old, with no other news", async () => {
	localStorage.clear();
	const at = new Date(Date.now() - FAILURE_NEEDS_MS + 700).toISOString();
	const day = Date.parse(at) + FAILURE_NEEDS_MS;
	const failed = {
		id: "00000000-0000-4000-8000-000000000001",
		status: "failed",
		kind: "chat",
		title: "Bisect the deploy",
		subject: "none",
		state: { status: "failed" },
		createdAt: at,
		updatedAt: at,
		lastActivityAt: at,
		unseen: false,
	};
	const root = createRootRoute({ component: ThreadList });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	const { container, acknowledgeUnmocked } = await renderWithApp(
		<RouterProvider router={router} />,
		{
			api: {
				"threads.feed": () => {
					const section = Date.now() < day ? "needs" : "active";
					const needs = Number(section === "needs");
					return {
						units: [{ section, threads: [{ ...failed, section }] }],
						nextCursor: null,
						counts: {
							needs,
							working: 0,
							active: 1 - needs,
							settled: 0,
							needsThreads: needs,
							needsAnswers: 0,
						},
					};
				},
				"threads.asks": { asks: [] },
			},
		},
	);
	const look = () =>
		container
			.querySelector('[data-testid="needs-bar-look"]')
			?.getAttribute("aria-label");
	await waitForUi(() => expect(look()).toBe("1 needs a look"));
	await waitForUi(() => expect(look()).toBe("0 need a look"));
	acknowledgeUnmocked();
});
