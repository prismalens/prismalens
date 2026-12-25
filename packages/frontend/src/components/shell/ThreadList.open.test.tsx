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
import { beforeEach, expect, it } from "vitest";
import { useFeedRow } from "@/lib/api/hooks/use-threads-orpc";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadList } from "./ThreadList";

const idOf = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, more: object = {}) => {
	const at = new Date(Date.UTC(2026, 10, 12) - n * 60_000).toISOString();
	return {
		id: idOf(n),
		status: "completed",
		kind: "chat",
		title: `Thread ${n}`,
		subject: "none",
		section: "active",
		state: { status: "done" },
		startedAt: at,
		createdAt: at,
		updatedAt: at,
		lastActivityAt: at,
		unseen: false,
		...more,
	};
};
const unit = (t: ReturnType<typeof row>) => ({
	section: "active",
	threads: [t],
});
const OPEN = 50;
const PINNED_AT = "2026-11-01T00:00:00.000Z";

function HeaderPin({ id }: { id: string }) {
	return <i data-testid="pin">{useFeedRow(id)?.pinnedAt ?? "none"}</i>;
}

/** The list beside thread `open`, with 40 of 60 threads loaded and the next page never answering. */
async function draw(open: number, own = row(open)) {
	const root = createRootRoute({
		component: () => (
			<>
				<ThreadList />
				<HeaderPin id={idOf(open)} />
			</>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({
			initialEntries: [`/threads/${idOf(open)}`],
		}),
	});
	await router.load();
	const counts = {
		needs: 0,
		working: 0,
		active: 60,
		settled: 0,
		needsThreads: 0,
	};
	const view = await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"threads.feed": ({ query }: ApiRequest) => {
				if (query.id)
					return {
						units: query.id === own.id ? [unit(own)] : [],
						nextCursor: null,
						counts: { ...counts, active: 1 },
					};
				if (query.cursor !== "0") return new Promise(() => {});
				return {
					units: Array.from({ length: 40 }, (_, i) => unit(row(i + 1))),
					nextCursor: 40,
					counts,
				};
			},
			"threads.asks": { asks: [] },
		},
	});
	const all = (id: string) => [
		...view.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	return {
		titles: () => all("thread-row").map((r) => r.textContent),
		more: () => all("threads-show-more").map((b) => b.textContent),
		pin: () => all("pin").map((p) => p.textContent),
		done: view.acknowledgeUnmocked,
	};
}

const first = (n: number) =>
	Array.from({ length: n }, (_, i) => `Thread ${i + 1}`);

beforeEach(() => localStorage.clear());

it("The open thread, past the page that loaded, comes after the rows shown and leaves the count of the rest", async () => {
	const list = await draw(OPEN);
	await waitForUi(() =>
		expect(list.titles()).toEqual([...first(25), `Thread ${OPEN}`]),
	);
	expect(list.more()).toEqual(["Show 34 more"]);
	list.done();
});

it("The open thread, loaded but past the rows shown, comes after them once", async () => {
	const list = await draw(30);
	await waitForUi(() =>
		expect(list.titles()).toEqual([...first(25), "Thread 30"]),
	);
	expect(list.more()).toEqual(["Show 34 more"]);
	list.done();
});

it("The open thread's pin is known to its header though no loaded page holds its row", async () => {
	const list = await draw(OPEN, row(OPEN, { pinnedAt: PINNED_AT }));
	await waitForUi(() => expect(list.pin()).toEqual([PINNED_AT]));
	list.done();
});
