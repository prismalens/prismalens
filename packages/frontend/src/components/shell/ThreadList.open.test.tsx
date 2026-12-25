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

/** The list beside thread `open`, with 40 of `active` threads loaded and the next page never answering. */
async function draw(open: number, own = row(open), active = 60) {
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
		active,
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

it.each([
	["one the server counted", 60],
	["one past the newest 500, which it did not count", 500],
])(
	"The open thread, on no loaded page while more are to load, comes after the rows shown, and Show more gives no number: %s",
	async (_, active) => {
		const list = await draw(OPEN, row(OPEN), active);
		await waitForUi(() =>
			expect(list.titles()).toEqual([...first(25), `Thread ${OPEN}`]),
		);
		expect(list.more()).toEqual(["Show more"]);
		list.done();
	},
);

it("The open thread, loaded but past the rows shown, comes after them once and is left out of the count", async () => {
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

/** The list with `open` drawn from `feed`, whose pages are all loaded. */
async function drawWhole(
	open: ReturnType<typeof row>,
	pages: ReturnType<typeof row>[][],
	counts: { active: number; settled: number },
) {
	const root = createRootRoute({ component: ThreadList });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: [`/threads/${open.id}`] }),
	});
	await router.load();
	const view = await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"threads.feed": ({ query }: ApiRequest) => {
				const n = query.id ? 0 : Number(query.cursor);
				return {
					units: (query.id ? [open] : (pages[n] ?? [])).map(unit),
					nextCursor: !query.id && n + 1 < pages.length ? n + 1 : null,
					counts: { needs: 0, working: 0, needsThreads: 0, ...counts },
				};
			},
			"threads.asks": { asks: [] },
		},
	});
	const texts = (id: string) =>
		[
			...view.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
		].map((r) => r.textContent);
	return { texts, done: view.acknowledgeUnmocked };
}

it("The open thread has its row when the server counts no open thread", async () => {
	const list = await drawWhole(row(OPEN), [[]], { active: 0, settled: 3 });
	await waitForUi(() =>
		expect(list.texts("thread-row")).toEqual([`Thread ${OPEN}`]),
	);
	expect(list.texts("threads-empty")).toEqual([]);
	list.done();
});

it("With every page loaded, Show more leaves out no thread for an open one the server did not count", async () => {
	const rows = Array.from({ length: 30 }, (_, i) => row(i + 1));
	const list = await drawWhole(row(OPEN), [rows], { active: 30, settled: 0 });
	await waitForUi(() =>
		expect(list.texts("thread-row")).toEqual([...first(25), `Thread ${OPEN}`]),
	);
	expect(list.texts("threads-show-more")).toEqual(["Show 5 more"]);
	list.done();
});

it("A pinned thread that comes again on a later page has one row", async () => {
	const pinned = row(9, { pinnedAt: PINNED_AT });
	const list = await drawWhole(
		row(1),
		[
			[pinned, row(1)],
			[row(2), pinned, row(10)],
		],
		{ active: 4, settled: 0 },
	);
	await waitForUi(() =>
		expect(list.texts("thread-row")).toEqual([
			"Thread 9",
			"Thread 1",
			"Thread 2",
			"Thread 10",
		]),
	);
	list.done();
});
