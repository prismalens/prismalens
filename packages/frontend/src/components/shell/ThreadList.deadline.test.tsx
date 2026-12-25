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
import { useNeedsCount } from "@/lib/attention/needs-count";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadList } from "./ThreadList";

const failedAt = (at: string) => ({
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
});

/** What the tab title counts: the list gives it. */
const Count = () => <output data-testid="count">{useNeedsCount()}</output>;

/** The list over a feed whose one seen failure turns a day old at `day`; `needsOn(n)` says whether read n still counts it. */
async function drawList(
	day: number,
	needsOn: (read: number) => boolean,
	loaded = true,
) {
	localStorage.clear();
	const failed = failedAt(new Date(day - FAILURE_NEEDS_MS).toISOString());
	const root = createRootRoute({
		component: () => (
			<>
				<Count />
				<ThreadList />
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	let reads = 0;
	const { container, acknowledgeUnmocked } = await renderWithApp(
		<RouterProvider router={router} />,
		{
			api: {
				"threads.feed": () => {
					reads++;
					const section = needsOn(reads) ? "needs" : "active";
					const needs = Number(section === "needs");
					return {
						units: loaded
							? [{ section, threads: [{ ...failed, section }] }]
							: [],
						nextCursor: null,
						counts: {
							needs,
							working: 0,
							active: 1 - needs,
							settled: 0,
							needsThreads: needs,
							needsAnswers: 0,
							...(needs ? { needsUntil: new Date(day).toISOString() } : {}),
						},
					};
				},
				"threads.asks": { asks: [] },
			},
		},
	);
	return {
		acknowledgeUnmocked,
		reads: () => reads,
		look: () => container.querySelector('[data-testid="count"]')?.textContent,
	};
}

it.each([
	["a loaded one", true],
	["one on a page not loaded yet", false],
])(
	"drops a failure already seen from what needs you as it turns a day old, with no other news: %s",
	async (_, loaded) => {
		const day = Date.now() + 700;
		const list = await drawList(day, () => Date.now() < day, loaded);
		await waitForUi(() => expect(list.look()).toBe("1"));
		await waitForUi(() => expect(list.look()).toBe("0"));
		list.acknowledgeUnmocked();
	},
);

it("reads the feed again when an answer worked out before that time arrives after it", async () => {
	const list = await drawList(Date.now() - 1000, (read) => read === 1);
	await waitForUi(() => expect(list.look()).toBe("0"));
	expect(list.reads()).toBe(2);
	list.acknowledgeUnmocked();
});

it("reads the feed once more, not over and over, when the server still counts a failure this device's clock says is past", async () => {
	const list = await drawList(Date.now() - 1000, () => true);
	await waitForUi(() => expect(list.reads()).toBe(2));
	await new Promise((done) => setTimeout(done, 500));
	expect(list.reads()).toBe(2);
	expect(list.look()).toBe("1");
	list.acknowledgeUnmocked();
});
