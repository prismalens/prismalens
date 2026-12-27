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
import { bucketLabel } from "./usage-math";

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

const tipOf = async (el: Element | null | undefined) => {
	const target = el as HTMLElement;
	await act(async () => target.focus());
	const tip = document.body.querySelector('[role="tooltip"]')?.textContent;
	await act(async () => target.blur());
	return tip;
};
const sources = (el: Element | null | undefined) =>
	[...(el?.querySelectorAll("[data-cost-source]") ?? [])].map((swatch) =>
		swatch.getAttribute("data-cost-source"),
	);
const about = () =>
	document.body.querySelector<HTMLButtonElement>(
		'button[aria-label="About the api estimate"]',
	);
const withModel = (model: string, b: UsageBucket): UsageSummary => ({
	...summary([]),
	models: [{ ...b, model, agent: "opencode", days: [] }],
});

describe("UsageReport's model card (#1180)", () => {
	const figures = () =>
		[...(card()?.querySelectorAll("dl > div") ?? [])]
			.slice(0, -6)
			.map((row) => [row.textContent, sources(row)]);
	const chartName = () =>
		card()?.querySelector("figure")?.getAttribute("aria-label");

	it("shows the model's costs by source with their swatches, per million on both, as the newest summary has them, and closes once the row is gone", async () => {
		const app = await renderWithApp(
			view(withModel("m", priced({ amount: 4 }, 2_000_000))),
		);
		await open();
		expect(figures()).toEqual([
			["Reported cost$4.00", ["reported"]],
			["Per million tokens$2.00", []],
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
			["API estimate≈ $12.34", ["estimated"]],
			["Per million tokens≈ $6.17", []],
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
			["Reported cost$4.00", ["reported"]],
			["API estimate≈ $2.00", ["estimated"]],
			["Per million tokens≈ $3.00", []],
		]);
		await app.rerender(view(withModel("m", priced({}))));
		expect(figures()).toEqual([
			["CostUnpriced", []],
			["Per million tokensUnpriced", []],
		]);
		await app.rerender(view(withModel("other", priced({ amount: 1 }))));
		expect(card()).toBeNull();
		await app.unmount();
	});

	it.each([
		["cost", { amount: 4 }, "Cost over time for m"],
		["tokens", { amount: 4 }, "Tokens over time for m"],
		["cost", {}, "Tokens over time for m"],
		["tokens", {}, "Tokens over time for m"],
	] as const)(
		"opened from the %s tab with cost %o, names its chart %s",
		async (measure, cost, name) => {
			const app = await renderWithApp(
				view(withModel("m", priced(cost)), measure),
			);
			await open();
			expect(chartName()).toBe(name);
			await app.unmount();
		},
	);

	it.each([
		[{ estimate: 2, estimatedTurns: 1, unpricedTurns: 2 }, "Change price"],
		[{ amount: 4, unpricedTurns: 1, estimatedTurns: 0 }, "Set a price"],
		[{ unpricedTurns: 1, estimatedTurns: 0 }, "Set a price"],
	])("with cost %o, the price button says %s", async (cost, words) => {
		const app = await renderWithApp(view(withModel("m", priced(cost))));
		await open();
		expect(text("price-offer")).toBe(words);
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
		"says on an all-estimated total, its row and the button beside the key, not on the key, that prices read at %s are list prices",
		async (pricesFrom, words) => {
			const s = summary([{ model: "m", estimate: 2.44 }]);
			const app = await renderWithApp(
				view({ ...s, totals: bucket(2.44), pricesFrom }, "cost"),
			);
			expect(text("usage-headline")).toBe("≈ $2.44");
			expect(await tipOf(find("usage-headline"))).toBe(words);
			expect(text("usage-row-cost")).toBe("≈ $2.44");
			expect(await tipOf(find("usage-row-cost"))).toBe(words);
			expect(text("usage-api-estimate")).toBe("API estimate");
			expect(await tipOf(find("usage-api-estimate"))).toBeUndefined();
			const popover = () =>
				document.body.querySelector('[data-float="pop"]')?.textContent;
			await waitForUi(() =>
				expect(about()?.getAttribute("aria-haspopup")).toBe("dialog"),
			);
			expect(popover()).toBeUndefined();
			await act(async () => about()?.click());
			await waitForUi(() => expect(popover()).toBe(words));
			await app.unmount();
		},
	);

	it("adds reported and estimated into the headline with ≈ only for an estimate, names each beside it, and counts only the turns with neither", async () => {
		const at = (cost: Cost, measure: "tokens" | "cost" = "cost") =>
			view({ ...summary([]), totals: priced(cost) }, measure);
		const shown = () => [
			text("usage-headline"),
			text("usage-reported"),
			text("usage-api-estimate"),
			text("usage-unpriced"),
		];
		const mixed = {
			amount: 28.17,
			estimate: 2.44,
			unpricedTurns: 5,
			estimatedTurns: 3,
		};
		const app = await renderWithApp(at(mixed));
		expect(shown()).toEqual([
			"≈ $30.61",
			"$28.17 reported",
			"≈ $2.44 API estimate",
			"2 turns unpriced",
		]);
		await app.rerender(
			at({ amount: 1.5, unpricedTurns: 0, estimatedTurns: 0 }),
		);
		expect(shown()).toEqual(["$1.50", "reported", undefined, undefined]);
		expect(about()).toBeNull();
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
		await app.rerender(at(mixed, "tokens"));
		expect(shown()).toEqual(["15", undefined, undefined, undefined]);
		await app.unmount();
	});
});

describe("UsageReport's breakdown", () => {
	it("shows one combined cost a row under Cost, with its share, a swatch for each source, reported first, and a hint naming them", async () => {
		const row = (model: string, cost: Cost) => ({
			...priced(cost),
			model,
			agent: "opencode",
			days: [],
		});
		const app = await renderWithApp(
			view(
				{
					...summary([]),
					totals: priced({ amount: 3, estimate: 5, estimatedTurns: 2 }),
					models: [
						row("both", { amount: 1, estimate: 1, estimatedTurns: 1 }),
						row("reported", { amount: 2 }),
						row("estimated", { estimate: 4, estimatedTurns: 1 }),
						row("neither", {}),
					],
				},
				"cost",
			),
		);
		const table = find("usage-breakdown-model");
		const rows = [...(table?.querySelectorAll("tbody tr") ?? [])];
		const cost = (i: number) => rows[i]?.querySelectorAll("td")[3];
		const figure = (i: number) =>
			cost(i)?.querySelector('[data-testid="usage-row-cost"]');
		expect(
			[...(table?.querySelectorAll("thead th") ?? [])].map(
				(th) => th.textContent,
			),
		).toEqual(["Model", "Tokens", "Share", "Cost"]);
		expect(
			rows.map((tr, i) => [
				tr.querySelectorAll("td")[2]?.textContent,
				cost(i)?.textContent,
				sources(cost(i)),
			]),
		).toEqual([
			["25%", "≈ $2.00", ["reported", "estimated"]],
			["25%", "$2.00", ["reported"]],
			["50%", "≈ $4.00", ["estimated"]],
			["0%", "Unpriced", []],
		]);
		expect(await tipOf(figure(0))).toBe(
			"$1.00 reported, ≈ $1.00 API estimate",
		);
		expect(await tipOf(figure(1))).toBe("As the agents reported it");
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

	it.each([
		["day", "Cost per day"],
		["hour", "Cost per hour"],
	] as const)("labels a chart by the %s as %s", async (step, name) => {
		const app = await renderWithApp(view({ ...summary([]), step }, "cost"));
		expect(
			document.body.querySelector("figure")?.getAttribute("aria-label"),
		).toBe(name);
		await app.unmount();
	});

	it("lists in a day's tooltip only the costs it has, each with its swatch, and the day's total beside the date when it has both", async () => {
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
		const head = () =>
			document.body.querySelector(
				".recharts-tooltip-wrapper .floating > div",
			)?.textContent;
		const date = (d: string) => bucketLabel(d, "day");
		const shows = (first: string, expected: (string | null)[][]) =>
			waitForUi(() =>
				expect([head(), lines()]).toEqual([first, expected]),
			);
		const next = () =>
			act(async () => {
				surface?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
				);
			});
		await act(async () => surface?.focus());
		await shows(`${date("2026-11-20")}≈ $5.40`, [
			["$5.00 reported", "reported"],
			["≈ $0.40 API estimate", "estimated"],
		]);
		await next();
		await shows(date("2026-11-21"), [["Nothing reported", null]]);
		await next();
		await shows(date("2026-11-22"), [["$3.00 reported", "reported"]]);
		await next();
		await shows(date("2026-11-23"), [["≈ $2.00 API estimate", "estimated"]]);
		await app.unmount();
	});
});
