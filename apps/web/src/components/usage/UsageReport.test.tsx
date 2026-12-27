// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageBucket, UsageSummary } from "@prismalens/wire";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatDate } from "@/lib/format-time";
import { renderWithApp } from "@/test/render";
import { UsageReport } from "./UsageReport";

vi.mock("@/lib/api/orpc-client", () => ({
	orpc: {
		usage: {
			prices: {
				queryOptions: () => ({
					queryKey: ["usage", "prices"],
					queryFn: async () => ({ prices: [] }),
				}),
			},
			setPrices: { mutationOptions: () => ({}) },
		},
	},
}));

const bucket = (estimate: number | null): UsageBucket => ({
	turns: 1,
	tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
	cost: {
		amount: null,
		currency: "USD",
		unpricedTurns: 1,
		estimate,
		estimatedTurns: estimate === null ? 0 : 1,
	},
});

const summary = (
	models: { model: string; estimate: number | null }[],
): UsageSummary => ({
	range: "7d",
	since: "2026-11-19T00:00:00.000Z",
	until: "2026-11-26T00:00:00.000Z",
	step: "day",
	totals: bucket(null),
	threads: 1,
	days: [],
	models: models.map((m) => ({
		...bucket(m.estimate),
		model: m.model,
		agent: "opencode",
		days: [],
	})),
	projects: [],
	agents: ["opencode"],
	silentAgents: [],
});

const view = (s: UsageSummary, measure: "tokens" | "cost" = "tokens") => (
	<TooltipProvider>
		<UsageReport summary={s} measure={measure} />
	</TooltipProvider>
);
const card = () =>
	document.body.querySelector('[data-testid="usage-model-card"]');
const open = async () => {
	const row = document.body.querySelector<HTMLButtonElement>(
		'[data-testid="usage-model-row"]',
	);
	await act(async () => row?.click());
};

describe("UsageReport's model card (#1180)", () => {
	it("shows the model's row as the newest summary has it, and closes once the row is gone", async () => {
		const app = await renderWithApp(
			view(summary([{ model: "m", estimate: null }])),
		);
		await open();
		expect(card()?.textContent).not.toContain("API estimate");
		await app.rerender(view(summary([{ model: "m", estimate: 12.34 }])));
		expect(card()?.textContent).toContain("API estimate$12.34");
		await app.rerender(view(summary([{ model: "other", estimate: 1 }])));
		expect(card()).toBeNull();
		await app.unmount();
	});
});

describe("UsageReport's estimate", () => {
	it.each([
		[
			"2026-12-12T12:00:00.000Z",
			`Estimated at list prices from ${formatDate("2026-12-12T12:00:00.000Z")}, not a bill`,
		],
		[undefined, "Estimated at list prices, not a bill"],
	])(
		"says on the total and on the row that prices read at %s are list prices, not a bill",
		async (pricesFrom, words) => {
			const s = summary([{ model: "m", estimate: 2.44 }]);
			const app = await renderWithApp(
				view({ ...s, totals: bucket(2.44), pricesFrom }, "cost"),
			);
			const tipOf = async (testId: string) => {
				const el = document.body.querySelector<HTMLElement>(
					`[data-testid="${testId}"]`,
				);
				await act(async () => el?.focus());
				const tip =
					document.body.querySelector('[role="tooltip"]')?.textContent;
				await act(async () => el?.blur());
				return [el?.textContent, tip];
			};
			expect(await tipOf("usage-headline")).toEqual(["≈ $2.44", words]);
			expect(await tipOf("usage-api-estimate")).toEqual([
				"API estimate",
				words,
			]);
			expect(await tipOf("usage-row-estimate")).toEqual(["≈ $2.44", words]);
			await app.unmount();
		},
	);

	it("stays beside the reported cost as its own figure once an agent reports one", async () => {
		const s = summary([{ model: "m", estimate: 2.44 }]);
		const totals = bucket(2.44);
		totals.cost.amount = 1.5;
		const app = await renderWithApp(view({ ...s, totals }, "cost"));
		const text = (testId: string) =>
			document.body.querySelector(`[data-testid="${testId}"]`)?.textContent;
		expect(text("usage-headline")).toBe("≈ $1.50");
		expect(text("usage-api-estimate")).toBe("≈ $2.44 API estimate");
		await app.unmount();
	});
});
