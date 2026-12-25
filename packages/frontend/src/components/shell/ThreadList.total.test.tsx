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
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadList } from "./ThreadList";

const at = "2026-11-12T15:15:00.000Z";
const running = {
	id: "00000000-0000-4000-8000-000000000001",
	status: "running",
	kind: "chat",
	title: "Bisect the deploy",
	subject: "none",
	section: "working",
	state: { status: "working" },
	startedAt: at,
	createdAt: at,
	updatedAt: at,
	lastActivityAt: at,
	unseen: false,
};

it("the folded Threads heading counts what needs you, what runs and the rest, past the page that loaded", async () => {
	localStorage.clear();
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
				// The next page never answers, so the total can only come from the counts.
				"threads.feed": ({ query }: ApiRequest) =>
					query.cursor === "1"
						? new Promise(() => {})
						: {
								units: [{ section: "working", threads: [running] }],
								nextCursor: 1,
								counts: {
									needs: 2,
									working: 7,
									active: 11,
									settled: 0,
									needsThreads: 2,
								},
							},
				"threads.asks": { asks: [] },
			},
		},
	);
	const q = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	await waitForUi(() =>
		expect(q("thread-row")?.textContent).toBe(running.title),
	);
	await act(async () => q("threads-toggle")?.click());
	expect(q("thread-section-threads-count")?.textContent).toBe("20");
	acknowledgeUnmocked();
});
