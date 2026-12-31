// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { ListNode } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { ListRow } from "./ListRow";

/** The row's menu code, held until a test lets it load. */
const menu = vi.hoisted(() => {
	let load = () => {};
	const held = new Promise<void>((resolve) => {
		load = resolve;
	});
	return { held, load: () => load() };
});
vi.mock("@/components/shell/ThreadMenu", async () => {
	await menu.held;
	return {
		ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
		ThreadMenu: () => null,
	};
});
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");
const at = new Date(NOW - 60_000).toISOString();

const row = () => document.querySelector('[data-testid="thread-row-wrap"]');
const card = () => document.querySelector('[data-testid="row-rest-card"]');
const waitFor = async (ok: () => boolean) => {
	for (let i = 0; i < 40 && !ok(); i++)
		await act(() => new Promise((r) => setTimeout(r, 50)));
};
/** What the browser sends for a pointer that arrives on `to`, having left nothing that is still there. */
const arrive = (to: Element | null) =>
	act(async () => {
		to?.dispatchEvent(
			new PointerEvent("pointerover", {
				bubbles: true,
				pointerType: "mouse",
				relatedTarget: null,
			}),
		);
	});

it("closes the row's card when the pointer leaves after the menu's code redrew the row under it", async () => {
	const info = { status: "done" };
	const thread = {
		id: "t1",
		title: "Check replica lag",
		status: "completed",
		createdAt: at,
		startedAt: at,
		lastActivityAt: at,
		settledAt: null,
		unseen: false,
		projectName: null,
		section: "active",
		state: info,
	} as unknown as ThreadRow;
	const root = createRootRoute({
		component: () => (
			<ListRow
				node={{ id: "t1", thread, info, at: NOW } as unknown as ListNode}
				now={NOW}
				on={false}
				askId={null}
				askCount={0}
				answering={false}
				onAnswering={() => {}}
				leaving={false}
			/>
		),
	});
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await renderWithApp(<RouterProvider router={router} />);
	const first = row();
	await arrive(first);
	await waitFor(() => card() !== null);
	expect(card()).not.toBeNull();

	menu.load();
	await waitFor(() => row() !== first);
	expect(first?.isConnected).toBe(false);
	expect(card()).not.toBeNull();
	await arrive(row());
	expect(card()).not.toBeNull();
	await arrive(document.body);
	expect(card()).toBeNull();
});
