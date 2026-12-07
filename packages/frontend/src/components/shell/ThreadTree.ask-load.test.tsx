// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk, ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orpc } from "@/lib/api/orpc-client";
import { threadList } from "@/lib/thread-list";
import { useThreadListModel } from "./ThreadList";
import { ThreadTreeView } from "./ThreadTree";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const chunk = vi.hoisted(() => ({ fails: true }));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
	useAnsweredHere: () => [],
}));
// The ask card's chunk fails to load, as on a dropped link, until `chunk.fails` clears.
vi.mock("./RowAskCard", async (importOriginal) => {
	if (chunk.fails) throw new Error("chunk failed");
	return importOriginal();
});
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));
vi.mock("@/components/inbox/use-inbox-data", () => ({
	useActiveIncidents: () => ({ incidents: [] }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const row = {
	id: "a",
	title: "Run the migration",
	status: "running",
	kind: "chat",
	origin: "local",
	schemaVersion: 1,
	createdAt: "2026-11-12T10:00:00.000Z",
	updatedAt: "2026-11-12T10:00:00.000Z",
	lastActivityAt: "2026-11-12T11:58:00.000Z",
	lastVisitedAt: "2026-11-12T11:58:00.000Z",
	settledAt: null,
	unseen: false,
	latestText: null,
	projectName: null,
	titleSetBy: null,
	serviceName: null,
	section: "active",
	state: { status: "approval" },
} as unknown as ThreadRow;
const ask = {
	askId: "00000000-0000-4000-8000-000000000001",
	threadId: "a",
	kind: "permission",
	requiresHost: false,
	source: { kind: "agent" },
	title: "Run the migration",
	openedAt: "2026-11-12T11:58:00.000Z",
} as PendingAsk;
const units: ThreadUnit[] = [
	{ section: "active", incident: null, threads: [row] },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

async function render(component = AskTree, client = new QueryClient()) {
	const route = createRootRoute({
		component,
	});
	const threadRoute = createRoute({
		getParentRoute: () => route,
		path: "/threads/$id",
	});
	const indexRoute = createRoute({ getParentRoute: () => route, path: "/" });
	const router = createRouter({
		routeTree: route.addChildren([indexRoute, threadRoute]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await act(async () =>
		root.render(
			<QueryClientProvider client={client}>
				{createElement(RouterProvider, { router })}
			</QueryClientProvider>,
		),
	);
	return router;
}

function AskTree() {
	return (
		<ThreadTreeView
			model={threadList(units)}
			asks={new Map([["a", [{ ask, ended: false, accessLevel: null }]]])}
			now={NOW}
			currentId={null}
		/>
	);
}

function LiveAskTree() {
	const { model, asks } = useThreadListModel();
	return (
		<ThreadTreeView model={model} asks={asks} now={NOW} currentId={null} />
	);
}

it("puts a pending permission in Needs you before the feed refresh arrives", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity } },
	});
	const feedKey = orpc.threads.feed.infiniteOptions({
		input: (cursor: number) => ({ cursor }),
		initialPageParam: 0,
		getNextPageParam: (page) => page.nextCursor ?? undefined,
	}).queryKey;
	const asksKey = orpc.threads.asks.queryKey({ input: {} });
	client.setQueryData(feedKey, {
		pages: [
			{
				nextCursor: null,
				counts: { needs: 0, active: 1, settled: 0, needsThreads: 0 },
				units: [
					{ ...units[0], threads: [{ ...row, state: { status: "working" } }] },
				],
			},
		],
		pageParams: [0],
	});
	client.setQueryData(asksKey, { asks: [] });
	await render(LiveAskTree, client);
	const state = () =>
		container
			.querySelector('[data-testid="thread-row"][data-id="a"]')
			?.getAttribute("data-state");
	expect(state()).toBe("working");
	await act(async () => {
		client.setQueryData(asksKey, {
			asks: [{ ask, ended: false, accessLevel: null }],
		});
	});
	await vi.waitFor(() => expect(state()).toBe("approval"));
	expect(
		container
			.querySelector('[data-testid="thread-section-needs"] [data-id="a"]')
			?.getAttribute("data-state"),
	).toBe("approval");
	expect(container.querySelector('[data-testid="row-answer"]')).not.toBeNull();
	await act(async () => {
		client.setQueryData(asksKey, {
			asks: [{ ask, ended: true, accessLevel: null }],
		});
	});
	await vi.waitFor(() => expect(state()).toBe("working"));
});

describe("an ask card whose code fails to load (#1020)", () => {
	it("says so and offers Retry and Open to answer, so the ask stays answerable", async () => {
		const router = await render();
		await act(async () => {
			(
				container.querySelector(
					'[data-testid="row-answer"]',
				) as HTMLElement | null
			)?.click();
		});
		const problem = () =>
			document.body.querySelector(
				'[data-testid="row-ask-card"] [data-testid="state-problem"]',
			);
		await vi.waitFor(() => expect(problem()).not.toBeNull(), {
			timeout: 3000,
		});
		expect(problem()?.textContent).toBe(
			"The ask did not load.RetryOpen to answer",
		);
		const button = (name: string) =>
			[...(problem()?.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent === name,
			) as HTMLButtonElement;
		await act(async () => button("Open to answer").click());
		expect(router.state.location.pathname).toBe("/threads/a");

		chunk.fails = false;
		await act(async () => button("Retry").click());
		const card = () =>
			document.body.querySelector(
				'[data-testid="row-ask-card"] [data-testid="row-ask"]',
			);
		await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 3000 });
		expect(problem()).toBeNull();
		expect(card()?.getAttribute("data-kind")).toBe("permission");
		expect(card()?.querySelector("p.font-medium")?.textContent).toBe(
			"Run the migration",
		);
		expect(
			[...(card()?.querySelectorAll("button") ?? [])].map((b) => b.textContent),
		).toEqual(["Approve", "Decline", "Deny with reason"]);
	});
});

describe("a click on an asking thread's row", () => {
	it("follows the row's link to the thread and opens no ask card", async () => {
		const router = await render();
		const link = container.querySelector(
			'[data-testid="thread-row"][data-id="a"]',
		) as HTMLElement;
		await act(async () => link.click());
		expect(router.state.location.pathname).toBe("/threads/a");
		expect(
			document.body.querySelector('[data-testid="row-ask-card"]'),
		).toBeNull();
		expect(
			container
				.querySelector('[data-testid="row-answer"]')
				?.getAttribute("aria-expanded"),
		).toBe("false");
	});
});
