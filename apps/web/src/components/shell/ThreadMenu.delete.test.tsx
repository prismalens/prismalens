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
import { afterEach, describe, expect, it } from "vitest";
import { toast } from "@/hooks/use-toast";
import { resetFeedback } from "@/lib/feedback";
import {
	applied,
	byId,
	counted,
	press,
	scheduleList,
	THREAD,
	Toasts,
} from "@/test/batch";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { type MenuThread, ThreadMenu } from "./ThreadMenu";
import type { ThreadPageControls } from "./thread.actions";

afterEach(async () => {
	// The toast list lives in module memory: leave it holding one closed, empty toast.
	await act(async () => toast({}).dismiss());
	resetFeedback();
});

const thread: MenuThread = {
	id: THREAD,
	title: "Fix login",
	status: "completed",
	repositoryId: null,
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
};
const controls: ThreadPageControls = {
	prLabel: "Pull request",
	openPr: () => {},
	openPane: () => {},
	kindLabel: "Subject",
	kindIcon: () => null,
	notify: () => {},
	mute: () => {},
	find: () => {},
} as unknown as ThreadPageControls;

const items = () =>
	Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
const item = (label: string) =>
	items().find((i) => i.textContent === label) ?? null;
const key = (el: Element | null, name: string) =>
	act(async () => {
		el?.dispatchEvent(
			new KeyboardEvent("keydown", { key: name, bubbles: true }),
		);
	});

/** The thread's ⋯ on its own page, opened from the keyboard. */
async function openMenu({
	where = "header",
	phone = false,
	scopes = ["threads:operate"],
}: {
	where?: "row" | "header";
	phone?: boolean;
	scopes?: string[];
} = {}) {
	const root = createRootRoute();
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({
				getParentRoute: () => root,
				path: "/threads/$id",
				component: () => (
					<ThreadMenu
						thread={thread}
						where={where}
						{...(phone ? { page: { controls, is: { phone: true } } } : {})}
					/>
				),
			}),
			createRoute({
				getParentRoute: () => root,
				path: "/",
				component: () => null,
			}),
		]),
		history: createMemoryHistory({ initialEntries: [`/threads/${THREAD}`] }),
	});
	const app = await renderWithApp(
		<Toasts>
			<RouterProvider router={router} />
		</Toasts>,
		{
			api: {
				"operator.whoami": { via: "local", scopes, reason: null },
				"threads.countBatch": counted(),
				"threads.applyBatch": applied(),
				"schedules.list": scheduleList(),
			},
		},
	);
	await waitForUi(() => expect(byId("thread-menu")).not.toBeNull());
	await waitForUi(() => expect(app.queryClient.isFetching()).toBe(0));
	await act(async () => byId("thread-menu")?.focus());
	await key(byId("thread-menu"), "Enter");
	await waitForUi(() => expect(item("RenameF2")).not.toBeNull());
	return { app, router };
}

describe("Delete in a thread's menu", () => {
	it.each([
		["a wide header", false],
		["a phone's header", true],
	])("asks about the thread from %s, by keyboard", async (_, phone) => {
		await openMenu({ phone });
		expect(byId("delete-thread-dialog")).toBeNull();
		await act(async () => item("Delete")?.focus());
		await key(item("Delete"), "Enter");
		await waitForUi(() =>
			expect(
				byId("delete-thread-dialog")?.querySelector("h2")?.textContent,
			).toBe("Delete Fix login?"),
		);
	});

	it("leaves the open thread once it is deleted", async () => {
		const { router } = await openMenu();
		await press(item("Delete"));
		await waitForUi(() =>
			expect(
				(byId("delete-thread-dialog-ok") as HTMLButtonElement | null)?.disabled,
			).toBe(false),
		);
		expect(router.state.location.pathname).toBe(`/threads/${THREAD}`);
		await press(byId("delete-thread-dialog-ok"));
		await waitForUi(() => expect(router.state.location.pathname).toBe("/"));
	});

	it("is not offered to a view-only device", async () => {
		await openMenu({ scopes: [] });
		expect(item("Delete")).toBeNull();
	});

	it("is not in a sidebar row's menu", async () => {
		await openMenu({ where: "row" });
		expect(item("Delete")).toBeNull();
	});
});
