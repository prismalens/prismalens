// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { AgentLimits } from "@prismalens/wire";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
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

afterEach(() => {
	vi.restoreAllMocks();
});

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

const open = async (routes: ApiMap = {}) => {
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
			...routes,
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
	const tabs = () =>
		[...app.container.querySelectorAll('[role="tab"]')].map(
			(t) => t.textContent,
		);
	return { app, q, tab, tabs };
};

const SCOPE = ["usage-range", "usage-project", "usage-agent"];

it("Range, Project and Agent stand on Tokens and Cost, and not on Limits", async () => {
	const { q, tab } = await open();
	const shown = () => SCOPE.filter((id) => q(id)?.closest("section") === null);
	expect(shown()).toEqual(SCOPE);
	await tab("usage-tab-cost");
	expect(shown()).toEqual(SCOPE);
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	expect(q("usage-limits")?.textContent).toContain("Held far down the list");
	expect(q("usage-range")).toBeNull();
	expect(q("usage-project")).toBeNull();
	// An agent's own row has this id too, so the picker is found by its place above the tabs.
	expect(shown()).toEqual([]);
});

it("a thread its agent's limit holds is listed when the thread list's first page does not reach it", async () => {
	const { q, tab } = await open();
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect(q("usage-waiting")?.textContent).toBe(
			"Held far down the listBlocked",
		),
	);
});

const nobodyHeld = {
	"threads.feed": {
		units: [],
		nextCursor: null,
		counts: { needs: 0, active: 0, settled: 0, needsThreads: 0 },
	},
};
const SILENT: AgentLimits[] = [
	{
		agent: "codex",
		windows: [],
		empty: "api-key",
		checkedAt: new Date().toISOString(),
	},
	{ agent: "opencode", windows: [], empty: "not-reported" },
];

it("says on Limits why each installed agent has no window", async () => {
	const { q, tab, tabs } = await open({
		...nobodyHeld,
		"usage.limits": { agents: SILENT },
	});
	expect(tabs()).toEqual(["Tokens", "Cost", "Limits"]);
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect([
			q("limits-empty-codex")?.textContent,
			q("limits-empty-opencode")?.textContent,
		]).toEqual([
			"Doesn't report limits: signed in with an API key",
			"Not reported",
		]),
	);
});

it("shows an agent's first limit once the read on open finds it", async () => {
	let read = false;
	const { q, tab, tabs } = await open({
		...nobodyHeld,
		"usage.limits": () => ({
			agents: [
				read
					? {
							agent: "claude-code",
							windows: [
								{
									window: "weekly",
									type: "seven_day",
									usedPercent: 12,
									resetsAt: null,
									status: null,
									at: new Date().toISOString(),
								},
							],
							checkedAt: new Date().toISOString(),
						}
					: { agent: "claude-code", windows: [], empty: "no-run-yet" },
				...SILENT,
			],
		}),
		"usage.readLimits": () => {
			read = true;
			return { agent: "claude-code", windows: [] };
		},
	});
	await waitForUi(() => expect(tabs()).toEqual(["Tokens", "Cost", "Limits"]));
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect(q("usage-window-used")?.textContent).toBe("12%"),
	);
});

it("offers Limits when the limits did not load, with a retry that brings them", async () => {
	let down = true;
	const { app, q, tab } = await open({
		...nobodyHeld,
		"usage.limits": () => {
			if (down) throw new Error("down");
			return {
				agents: [
					{
						agent: "claude-code",
						windows: [],
						empty: "no-run-yet",
						triedAt: new Date().toISOString(),
					},
				],
			};
		},
	});
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	expect(app.container.textContent).toContain("Limits did not load.");
	down = false;
	const retry = [...app.container.querySelectorAll("button")].find(
		(b) => b.textContent === "Retry",
	);
	await act(async () => retry?.click());
	await waitForUi(() =>
		expect(q("limits-refresh-claude-code")?.textContent).toBe("Refresh"),
	);
});

it("lists a held thread that is on the feed's second page", async () => {
	const { q, tab } = await open({
		"threads.feed": ({ query }: ApiRequest) => {
			const second = query.cursor === "100";
			return {
				units: [
					{
						section: "needs",
						threads: [
							second
								? held
								: {
										...held,
										id: "f8888888-8888-4888-8888-888888888888",
										title: "On the first page",
									},
						],
					},
				],
				nextCursor: second ? null : 100,
				counts: { needs: 2, active: 0, settled: 0, needsThreads: 2 },
			};
		},
	});
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	await waitForUi(() =>
		expect(q("usage-waiting")?.textContent).toBe(
			"On the first pageBlockedHeld far down the listBlocked",
		),
	);
});

it("says the held threads did not load, with a retry that brings them", async () => {
	let down = true;
	const { app, q, tab } = await open({
		"threads.feed": () => {
			if (down) throw new Error("down");
			return {
				units: [{ section: "needs", threads: [held] }],
				nextCursor: null,
				counts: { needs: 1, active: 0, settled: 0, needsThreads: 1 },
			};
		},
	});
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	expect(app.container.textContent).toContain("Held threads did not load.");
	down = false;
	const retry = [...app.container.querySelectorAll("button")].find(
		(b) => b.textContent === "Retry",
	);
	await act(async () => retry?.click());
	await waitForUi(() =>
		expect(q("usage-waiting")?.textContent).toBe(
			"Held far down the listBlocked",
		),
	);
	expect(app.container.textContent).not.toContain("Held threads did not load.");
});

it("keeps an agent's row and the Limits tab when no thread is held any more", async () => {
	let holds = true;
	const { app, q, tab, tabs } = await open({
		"threads.feed": () => ({
			units: holds ? [{ section: "needs", threads: [held] }] : [],
			nextCursor: null,
			counts: { needs: 1, active: 0, settled: 0, needsThreads: 1 },
		}),
	});
	await waitForUi(() => expect(q("usage-tab-limits")).not.toBeNull());
	await tab("usage-tab-limits");
	holds = false;
	await act(async () => {
		await app.queryClient.invalidateQueries();
	});
	await waitForUi(() => expect(q("usage-waiting")).toBeNull());
	expect(q("limits-empty-opencode")?.textContent).toBe("Not reported");
	await tab("usage-tab-tokens");
	expect(tabs()).toEqual(["Tokens", "Cost", "Limits"]);
});

it("the line under the report claims no missing cost for an agent whose turns are priced", async () => {
	// happy-dom lays nothing out, and the chart warns when it measures no size.
	for (const side of ["clientWidth", "clientHeight"] as const)
		vi.spyOn(HTMLElement.prototype, side, "get").mockReturnValue(300);
	const model = (agent: string, estimate: number | null) => ({
		...none,
		turns: 1,
		cost: {
			...none.cost,
			unpricedTurns: 1,
			estimate,
			estimatedTurns: estimate === null ? 0 : 1,
		},
		model: `${agent}-model`,
		agent,
		days: [],
	});
	await open({
		"usage.summary": {
			range: "7d",
			since: "2026-11-19T00:00:00.000Z",
			until: "2026-11-26T00:00:00.000Z",
			step: "day",
			totals: { ...none, turns: 4 },
			threads: 4,
			days: [],
			models: [model("codex", 6.4), model("opencode", 1), model("grok", null)],
			projects: [],
			agents: ["codex", "opencode", "grok"],
			silentAgents: [],
		},
	});
	const gaps = () =>
		[...document.body.querySelectorAll('[data-testid="usage-gap"]')].map(
			(g) => [g.getAttribute("data-agent"), g.textContent],
		);
	await waitForUi(() =>
		expect(gaps()).toEqual([
			["codex", "No limits"],
			["opencode", "No limits"],
			["grok", "Tokens only"],
		]),
	);
});
