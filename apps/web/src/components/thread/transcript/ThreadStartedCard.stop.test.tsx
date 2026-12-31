// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { invalidateTopics } from "@/lib/api/live-refresh";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { ThreadStartedCard } from "./ThreadCards";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useNavigate: () => () => {},
}));

const PARENT = "00000000-0000-4000-8000-0000000000aa";
const CHILD = "00000000-0000-4000-8000-000000000001";

afterEach(() => vi.restoreAllMocks());

/** The card of a running child whose server is at `now.root`. */
async function card(now: { root: string }, stop: () => unknown) {
	const asked: unknown[] = [];
	const app = await renderWithApp(
		<ThreadStartedCard
			event={
				{
					kind: "thread_started",
					runId: PARENT,
					childId: CHILD,
					title: "Check the pool",
					link: `/threads/${CHILD}`,
				} as never
			}
		/>,
		{
			api: {
				"threadTree.links": () => ({
					startedBy: null,
					started: [
						{
							id: CHILD,
							title: `Check the ${now.root} pool`,
							link: `/threads/${CHILD}`,
							state: "running",
							unread: 0,
							rootRequestId: now.root,
						},
					],
					chainId: PARENT,
				}),
				"threadRuns.cancel": ({ params, body }: ApiRequest) => {
					asked.push({ params, body });
					return stop();
				},
			},
		},
	);
	const shows = (root: string) =>
		waitForUi(() =>
			expect(app.container.textContent).toContain(`Check the ${root} pool`),
		);
	const pressStop = async () => {
		await act(async () => {
			app.container
				.querySelector('[data-testid="tree-started"]')
				?.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				);
		});
		const item = () =>
			[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
				(i) => i.textContent === "Stop",
			);
		await waitForUi(() => expect(item()?.textContent).toBe("Stop"));
		await act(async () => item()?.click());
	};
	await shows("first");
	return { app, asked, shows, pressStop };
}

const names = (rootRequestId: string) => ({
	params: { id: CHILD },
	body: { rootRequestId },
});

it("Stop on a started thread names the message its card shows, which the child's own hint moves on", async () => {
	const now = { root: "first" };
	const { app, asked, shows, pressStop } = await card(now, () => ({
		id: CHILD,
		status: "running",
	}));

	now.root = "second";
	await act(async () =>
		invalidateTopics(app.queryClient, ["threadRuns"], [CHILD]),
	);
	await shows("second");
	await pressStop();

	await waitForUi(() => expect(asked).toEqual([names("second")]));
});

it("a refused Stop reads the links again, so the next press names what runs now", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const now = { root: "first" };
	const { asked, shows, pressStop } = await card(now, () => {
		throw new Error("That message has already finished.");
	});

	now.root = "second";
	await pressStop();
	await shows("second");
	await pressStop();

	await waitForUi(() =>
		expect(asked).toEqual([names("first"), names("second")]),
	);
});
