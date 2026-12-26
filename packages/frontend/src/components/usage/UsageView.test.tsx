// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { UsageView } from "./UsageView";

vi.mock("@tanstack/react-router", async (original) => ({
	...(await original<typeof import("@tanstack/react-router")>()),
	Link: ({
		children,
		params,
		...rest
	}: {
		children: ReactNode;
		params: { id: string };
	}) => (
		<a
			href={`/threads/${params.id}`}
			data-testid={rest["data-testid" as never]}
		>
			{children}
		</a>
	),
}));

const none = {
	turns: 0,
	tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	cost: {
		amount: null,
		currency: "USD",
		unpricedTurns: 0,
		estimate: null,
		estimatedTurns: 0,
	},
};
const held = {
	id: "f7777777-7777-4777-8777-777777777777",
	title: "Held far down the list",
	harness: "opencode",
	limit: { resetsAt: null },
};

const open = async () => {
	const app = await renderWithApp(<UsageView />, {
		api: {
			"usage.summary": {
				range: "7d",
				since: "2026-11-19T00:00:00.000Z",
				until: "2026-11-26T00:00:00.000Z",
				step: "day",
				totals: none,
				threads: 0,
				days: [],
				models: [],
				projects: [],
				agents: [],
				silentAgents: [],
			},
			"usage.prices": { prices: [] },
			"usage.limits": {
				agents: [{ agent: "opencode", windows: [], empty: "not-reported" }],
			},
			// The plain feed's first page does not reach the held thread.
			"threads.feed": ({ query }: ApiRequest) => ({
				units:
					query.limited === "true"
						? [{ section: "needs", threads: [held] }]
						: [],
				nextCursor: query.limited === "true" ? null : 40,
				counts: { needs: 1, active: 0, settled: 0, needsThreads: 1 },
			}),
		},
	});
	const q = (id: string) =>
		app.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const tab = (id: string) =>
		act(async () => {
			q(id)?.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, button: 0 }),
			);
			q(id)?.click();
		});
	return { q, tab };
};

const SCOPE = ["usage-range", "usage-project", "usage-agent"];

it("Range, Project and Agent stand on Tokens and Cost, and not on Limits", async () => {
	const { q, tab } = await open();
	const shown = () => SCOPE.filter((id) => q(id)?.closest("section") === null);
	expect(shown()).toEqual(SCOPE);
	await tab("usage-tab-cost");
	expect(shown()).toEqual(SCOPE);
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect(q("usage-limits")?.textContent).toContain("Not reported"),
	);
	expect(q("usage-range")).toBeNull();
	expect(q("usage-project")).toBeNull();
});

it("a thread its agent's limit holds is listed when the thread list's first page does not reach it", async () => {
	const { q, tab } = await open();
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect(q("usage-waiting")?.textContent).toBe(
			"Held far down the listBlocked",
		),
	);
});
