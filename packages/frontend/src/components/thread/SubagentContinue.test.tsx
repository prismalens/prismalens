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
import { describe, expect, it, vi } from "vitest";
import type { SubagentView } from "@/lib/subagents";
import { type ApiMap, renderWithApp } from "@/test/render";
import { SubagentPane } from "./SubagentPane";

vi.mock("@/components/investigation/Transcript", () => ({
	Transcript: () => null,
}));

const RUN_ID = "00000000-0000-4000-8000-000000000001";
const NEW_ID = "00000000-0000-4000-8000-000000000002";

const view = (over: Partial<SubagentView> = {}): SubagentView => ({
	sessionId: "s1",
	parent: [],
	title: "Check deploys",
	task: "List deploys in the last hour",
	state: "running",
	canCancel: true,
	step: null,
	startedAt: "2026-11-06T10:03:00Z",
	textCapped: false,
	...over,
});

const q = <T extends Element = HTMLElement>(id: string) =>
	document.body.querySelector<T>(`[data-testid="${id}"]`);

const flush = () =>
	act(async () => {
		await new Promise((r) => setTimeout(r, 10));
	});

async function open(
	state: SubagentView["state"] = "running",
	api: ApiMap = {},
) {
	const rootRoute = createRootRoute();
	const home = createRoute({
		getParentRoute: () => rootRoute,
		path: "/",
		component: () => (
			<SubagentPane
				runId={RUN_ID}
				agent={view({ state })}
				events={[]}
				live={state === "running"}
			/>
		),
	});
	const threadPage = createRoute({
		getParentRoute: () => rootRoute,
		path: "/threads/$id",
		component: () => null,
	});
	const router = createRouter({
		routeTree: rootRoute.addChildren([home, threadPage]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await renderWithApp(<RouterProvider router={router} />, {
		api: {
			"investigations.subagentEvents": { events: [], capped: false },
			...api,
		},
	});
	await vi.waitFor(() => expect(q("subagent-pane")?.tagName).toBe("DIV"));
	return router;
}

const click = async (el: Element | null | undefined) => {
	await act(async () => (el as HTMLElement | null | undefined)?.click());
	await flush();
};

const NO_DIALOG = () => [
	document.body.querySelector("textarea"),
	document.body.querySelector('[role="dialog"]'),
];

describe("a sub-agent's Continue as thread", () => {
	it.each(["running", "completed", "failed", "cancelled"] as const)(
		"is offered while it is %s",
		async (state) => {
			await open(state);
			expect(q("subagent-continue")?.textContent).toBe("Continue as thread");
		},
	);

	it("sends this sub-agent with no text on one click and goes to the new thread, opening no dialog", async () => {
		const asked: unknown[] = [];
		const router = await open("completed", {
			"threads.continueSubagent": ({ params, body }) => {
				asked.push({ params, sent: Object.keys(body ?? {}) });
				return { investigationId: NEW_ID };
			},
		});

		await click(q("subagent-continue"));

		await vi.waitFor(() =>
			expect(router.state.location.pathname).toBe(`/threads/${NEW_ID}`),
		);
		expect(asked).toEqual([
			{ params: { id: RUN_ID, sessionId: "s1" }, sent: [] },
		]);
		expect(NO_DIALOG()).toEqual([null, null]);
	});

	it("sends one request for two fast clicks", async () => {
		let answer: (v: unknown) => void = () => {};
		const asked: unknown[] = [];
		const router = await open("completed", {
			"threads.continueSubagent": () => {
				asked.push(1);
				return new Promise((r) => {
					answer = r;
				});
			},
		});
		const button = q("subagent-continue");

		await act(async () => {
			button?.click();
			button?.click();
		});
		await flush();
		await click(q("subagent-continue"));

		expect(asked).toHaveLength(1);
		await act(async () => answer({ investigationId: NEW_ID }));
		await vi.waitFor(() =>
			expect(router.state.location.pathname).toBe(`/threads/${NEW_ID}`),
		);
		expect(asked).toHaveLength(1);
	});

	it("shows a refusal in the pane with its message and stays on the page", async () => {
		// happy-dom has no reportError, which the action path calls on a failure.
		vi.stubGlobal("reportError", vi.fn());
		const router = await open("completed", {
			"threads.continueSubagent": () => {
				throw new Error("No such sub-agent");
			},
		});

		await click(q("subagent-continue"));

		await vi.waitFor(() =>
			expect(
				q("subagent-pane")?.querySelector('[role="alert"]')?.textContent,
			).toBe("No such sub-agent"),
		);
		expect(router.state.location.pathname).toBe("/");
		expect(NO_DIALOG()).toEqual([null, null]);
	});
});

describe("a sub-agent pane's one error line", () => {
	const CONTINUE = {
		testId: "subagent-continue",
		route: "threads.continueSubagent",
		message: "No such sub-agent",
	} as const;
	const CANCEL = {
		testId: "subagent-cancel",
		route: "investigations.cancelSubagent",
		message: "The agent already stopped",
	} as const;
	const alerts = () =>
		Array.from(
			q("subagent-pane")?.querySelectorAll('[role="alert"]') ?? [],
			(a) => a.textContent,
		);

	it.each([
		{ order: "Continue then Cancel", first: CONTINUE, second: CANCEL },
		{ order: "Cancel then Continue", first: CANCEL, second: CONTINUE },
	])(
		"shows only the latest failure after $order, and drops the earlier one while the second request is pending",
		async ({ first, second }) => {
			// happy-dom has no reportError, which the action path calls on a failure.
			vi.stubGlobal("reportError", vi.fn());
			let refuse: (e: Error) => void = () => {};
			const asked: string[] = [];
			await open("running", {
				[first.route]: () => {
					asked.push(first.route);
					throw new Error(first.message);
				},
				[second.route]: () => {
					asked.push(second.route);
					return new Promise((_, reject) => {
						refuse = reject;
					});
				},
			});

			await click(q(first.testId));
			await vi.waitFor(() => expect(alerts()).toEqual([first.message]));

			await click(q(second.testId));
			expect(asked).toEqual([first.route, second.route]);
			// Soft, so the run also shows what the line says once the second request fails.
			expect.soft(alerts()).toEqual([]);

			await act(async () => refuse(new Error(second.message)));
			await flush();
			expect(alerts()).toEqual([second.message]);
		},
	);
});
