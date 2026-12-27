// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { UsageBucket, UsageSummary } from "@prismalens/wire";
import { act, cloneElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatDate } from "@/lib/format-time";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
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

// happy-dom gives the container no size, so the chart would draw nothing.
vi.mock("recharts", async (original) => ({
	...(await original<typeof import("recharts")>()),
	ResponsiveContainer: ({
		children,
	}: {
		children: ReactElement<{ width: number; height: number }>;
	}) => cloneElement(children, { width: 600, height: 200 }),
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

type Cost = Partial<UsageBucket["cost"]>;
const priced = (cost: Cost, total = 15): UsageBucket => {
	const base = bucket(null);
	return {
		...base,
		tokens: { ...base.tokens, total },
		cost: { ...base.cost, ...cost },
	};
};
const find = (testId: string) =>
	document.body.querySelector(`[data-testid="${testId}"]`);
const text = (testId: string) => find(testId)?.textContent;

describe("UsageReport's model card (#1180)", () => {
	const withModel = (model: string, b: UsageBucket): UsageSummary => ({
		...summary([]),
		models: [{ ...b, model, agent: "opencode", days: [] }],
	});
	const figures = () =>
		[...(card()?.querySelectorAll("dl > div") ?? [])]
			.slice(0, -6)
			.map((row) => row.textContent);

	it("shows the model's costs, per million on both kinds, as the newest summary has them, and closes once the row is gone", async () => {
		const app = await renderWithApp(
			view(withModel("m", priced({ amount: 4 }, 2_000_000))),
		);
		await open();
		expect(figures()).toEqual([
			"Cost, estimate$4.00",
			"Per million tokens$2.00",
		]);
		await app.rerender(
			view(
				withModel(
					"m",
					priced({ estimate: 12.34, estimatedTurns: 1 }, 2_000_000),
				),
			),
		);
		expect(figures()).toEqual([
			"API estimate≈ $12.34",
			"Per million tokens≈ $6.17",
		]);
		await app.rerender(
			view(
				withModel(
					"m",
					priced({ amount: 4, estimate: 2, estimatedTurns: 1 }, 2_000_000),
				),
			),
		);
		expect(figures()).toEqual([
			"Cost, estimate$4.00",
			"API estimate≈ $2.00",
			"Per million tokens≈ $3.00",
		]);
		await app.rerender(view(withModel("other", priced({ amount: 1 }))));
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

	it("adds reported and estimated into the headline, names each beside it, and counts only the turns with neither", async () => {
		const at = (cost: Cost) =>
			view({ ...summary([]), totals: priced(cost) }, "cost");
		const shown = () => [
			text("usage-headline"),
			text("usage-reported"),
			text("usage-api-estimate"),
			text("usage-unpriced"),
		];
		const app = await renderWithApp(
			at({
				amount: 28.17,
				estimate: 2.44,
				unpricedTurns: 5,
				estimatedTurns: 3,
			}),
		);
		expect(shown()).toEqual([
			"≈ $30.61",
			"$28.17 reported",
			"≈ $2.44 API estimate",
			"2 turns unpriced",
		]);
		await app.rerender(
			at({ amount: 1.5, unpricedTurns: 0, estimatedTurns: 0 }),
		);
		expect(shown()).toEqual(["≈ $1.50", undefined, undefined, undefined]);
		await app.rerender(
			at({ estimate: 2.44, unpricedTurns: 3, estimatedTurns: 3 }),
		);
		expect(shown()).toEqual(["≈ $2.44", undefined, "API estimate", undefined]);
		await app.rerender(at({ unpricedTurns: 1, estimatedTurns: 0 }));
		expect(shown()).toEqual([
			"Unpriced",
			undefined,
			undefined,
			"1 turn unpriced",
		]);
		await app.unmount();
	});
});

describe("UsageReport's breakdown", () => {
	it("shares out the combined cost and shows each kind a row has", async () => {
		const row = (model: string, cost: Cost) => ({
			...priced(cost),
			model,
			agent: "opencode",
			days: [],
		});
		const cells = () =>
			[
				...document.body.querySelectorAll(
					'[data-testid="usage-breakdown-model"] tbody tr',
				),
			].map((tr) =>
				[...tr.querySelectorAll("td")].slice(2).map((td) => td.textContent),
			);
		const app = await renderWithApp(
			view(
				{
					...summary([]),
					totals: priced({ amount: 1, estimate: 7, estimatedTurns: 2 }),
					models: [
						row("both", { amount: 1, estimate: 1, estimatedTurns: 1 }),
						row("estimated", { estimate: 6, estimatedTurns: 1 }),
					],
				},
				"cost",
			),
		);
		expect(cells()).toEqual([
			["25%", "$1.00≈ $1.00"],
			["75%", "≈ $6.00"],
		]);
		await app.rerender(
			view(
				{
					...summary([]),
					totals: priced({ estimate: 6, estimatedTurns: 1 }),
					models: [row("estimated", { estimate: 6, estimatedTurns: 1 })],
				},
				"cost",
			),
		);
		expect(cells()).toEqual([["100%", "≈ $6.00"]]);
		await app.unmount();
	});
});

describe("UsageReport's cost chart", () => {
	const day = (date: string, cost: Cost, turns = 1) => ({
		...priced(cost),
		turns,
		day: date,
	});
	const chart = (days: UsageSummary["days"]) =>
		view({ ...summary([]), days }, "cost");

	it("stacks each day's estimate on its reported cost, on one scale", async () => {
		const app = await renderWithApp(
			chart([
				day("2026-11-20", { amount: 5, estimate: 0.4, estimatedTurns: 1 }),
				day("2026-11-21", { estimate: 10, estimatedTurns: 1 }),
			]),
		);
		const bars = [
			...document.body.querySelectorAll(
				".recharts-bar-rectangle path.recharts-rectangle",
			),
		].map((bar) => ({
			x: Number(bar.getAttribute("x")),
			y: Number(bar.getAttribute("y")),
			height: Number(bar.getAttribute("height")),
		}));
		// Reported bars first, then estimates; a zero has no bar.
		expect(bars).toHaveLength(3);
		const [reported, onTop, alone] = bars as [
			(typeof bars)[number],
			(typeof bars)[number],
			(typeof bars)[number],
		];
		expect(onTop.x).toBe(reported.x);
		expect(onTop.y + onTop.height).toBeCloseTo(reported.y, 5);
		expect(onTop.height / reported.height).toBeCloseTo(0.08, 5);
		expect(alone.height / reported.height).toBeCloseTo(2, 5);
		expect(alone.y + alone.height).toBeCloseTo(reported.y + reported.height, 5);
		await app.unmount();
	});

	it("lists in a day's tooltip only the costs it has, each with its swatch", async () => {
		const app = await renderWithApp(
			chart([
				day("2026-11-20", { amount: 5, estimate: 0.4, estimatedTurns: 1 }),
				day("2026-11-21", { unpricedTurns: 0 }, 0),
				day("2026-11-22", { amount: 3, unpricedTurns: 0 }),
				day("2026-11-23", { estimate: 2, estimatedTurns: 1 }),
			]),
		);
		const surface = document.body.querySelector<SVGSVGElement>(
			"svg.recharts-surface",
		);
		const lines = () =>
			[
				...document.body.querySelectorAll(
					".recharts-tooltip-wrapper .floating > div",
				),
			]
				.slice(1)
				.map((line) => [
					line.textContent,
					line
						.querySelector("[data-cost-source]")
						?.getAttribute("data-cost-source") ?? null,
				]);
		const shows = (expected: (string | null)[][]) =>
			waitForUi(() => expect(lines()).toEqual(expected));
		const next = () =>
			act(async () => {
				surface?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
				);
			});
		await act(async () => surface?.focus());
		await shows([
			["$5.00 reported", "reported"],
			["≈ $0.40 API estimate", "estimated"],
		]);
		await next();
		await shows([["Nothing reported", null]]);
		await next();
		await shows([["$3.00 reported", "reported"]]);
		await next();
		await shows([["≈ $2.00 API estimate", "estimated"]]);
		await app.unmount();
	});
});
