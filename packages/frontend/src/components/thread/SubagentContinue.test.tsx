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

const openDialog = async () => {
	await click(q("subagent-continue"));
	expect(q("continue-subagent-dialog")?.getAttribute("role")).toBe("dialog");
};

/** The dialog's textarea by the name a screen reader gives it. */
const message = () =>
	Array.from(
		q("continue-subagent-dialog")?.querySelectorAll("textarea") ?? [],
	).find(
		(t) =>
			(t.getAttribute("aria-label") ?? t.labels?.[0]?.textContent) ===
			"First message",
	);

const submit = () =>
	Array.from(
		q("continue-subagent-dialog")?.querySelectorAll("button") ?? [],
	).find((b) => b.textContent === "Continue as thread");

async function type(text: string) {
	const box = message();
	expect(box?.tagName).toBe("TEXTAREA");
	await act(async () => {
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(box, text);
		box?.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

describe("a sub-agent's Continue as thread", () => {
	it.each(["running", "completed", "failed", "cancelled"] as const)(
		"is offered while it is %s",
		async (state) => {
			await open(state);
			expect(q("subagent-continue")?.textContent).toBe("Continue as thread");
		},
	);

	it("opens a dialog for the first message, the pane holding no textarea before that", async () => {
		await open();
		expect(q("subagent-continue")?.textContent).toBe("Continue as thread");
		expect(document.body.querySelector("textarea")).toBeNull();
		await openDialog();
		expect(message()?.value).toBe("");
		expect(submit()?.textContent).toBe("Continue as thread");
	});

	it("holds Continue as thread while the message is blank", async () => {
		await open();
		await openDialog();
		const held = [submit()?.disabled];
		await type("  \n ");
		held.push(submit()?.disabled);
		await type("Go on");
		held.push(submit()?.disabled);
		expect(held).toEqual([true, true, false]);
	});

	it("sends the trimmed text for this sub-agent and goes to the new thread", async () => {
		const asked: unknown[] = [];
		const router = await open("completed", {
			"threads.continueSubagent": ({ params, body }) => {
				asked.push({ params, body });
				return { investigationId: NEW_ID, jobId: "job-1", queued: true };
			},
		});
		await openDialog();
		await type("  Check the replica too  ");
		await click(submit());
		await vi.waitFor(() =>
			expect(router.state.location.pathname).toBe(`/threads/${NEW_ID}`),
		);
		expect(asked).toEqual([
			{
				params: { id: RUN_ID, sessionId: "s1" },
				body: { text: "Check the replica too" },
			},
		]);
	});

	it("shows a refusal in the dialog, which stays open with its text", async () => {
		const router = await open("completed", {
			"threads.continueSubagent": () => {
				throw new Error("No such sub-agent");
			},
		});
		await openDialog();
		await type("Check the replica too");
		await click(submit());
		await vi.waitFor(() =>
			expect(
				q("continue-subagent-dialog")?.querySelector('[role="alert"]')
					?.textContent,
			).toBe("No such sub-agent"),
		);
		expect(message()?.value).toBe("Check the replica too");
		expect(router.state.location.pathname).toBe("/");
	});
});
