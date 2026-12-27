// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageBucket, UsageSummary } from "@prismalens/wire";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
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

const view = (s: UsageSummary) => (
	<TooltipProvider>
		<UsageReport summary={s} measure="tokens" />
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

describe("UsageReport's cost with estimates (#1180)", () => {
	const priced = (
		amount: number | null,
		estimate: number | null,
		unpricedTurns: number,
		estimatedTurns: number,
	): UsageBucket => ({
		...bucket(null),
		cost: {
			amount,
			currency: "USD",
			unpricedTurns,
			estimate,
			estimatedTurns,
		},
	});

	it("counts the estimate in the headline and rows, and only costless turns read unpriced", async () => {
		const app = await renderWithApp(
			<TooltipProvider>
				<UsageReport
					summary={{
						...summary([]),
						totals: priced(3, 2, 3, 2),
						models: [
							{
								...priced(3, null, 0, 0),
								model: "reported",
								agent: "claude-code",
								days: [],
							},
							{
								...priced(null, 2, 3, 2),
								model: "estimated",
								agent: "codex",
								days: [],
							},
						],
					}}
					measure="cost"
				/>
			</TooltipProvider>,
		);
		const text = (id: string) =>
			document.body.querySelector(`[data-testid="${id}"]`)?.textContent;
		expect(text("usage-headline")).toBe("≈ $5.00");
		expect(text("usage-api-estimate")).toBe("≈ $2.00 API estimate");
		expect(text("usage-unpriced")).toBe("1 turn unpriced");
		const cells = [
			...document.body.querySelectorAll('[data-testid="usage-model-row"]'),
		].map((b) =>
			[...(b.closest("tr")?.querySelectorAll("td") ?? [])]
				.slice(-2)
				.map((td) => td.textContent),
		);
		expect(cells).toEqual([
			["60%", "$3.00"],
			["40%", "≈ $2.00"],
		]);
		await app.unmount();
	});
});
