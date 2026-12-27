// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { listPriceAt, type PriceList, withPrices } from "./price-list.js";
import { estimateCost, pricedAs } from "./prices.js";

describe("estimateCost, by each adapter's token shape", () => {
	const p = { input: 1, output: 10, cacheRead: 0.1, cacheWrite: 2 };
	const M = 1_000_000;

	it("Claude Code: input leaves out cache, the total counts each part once", () => {
		const usage = {
			inputTokens: M,
			outputTokens: M,
			cacheReadTokens: 10 * M,
			cacheWriteTokens: M,
			totalTokens: 13 * M,
		};
		expect(estimateCost(usage, p)).toBe(14);
	});

	it("Codex: reasoning sits inside output, so thoughts are not charged again", () => {
		const usage = {
			inputTokens: M,
			outputTokens: 2 * M,
			thoughtTokens: M / 2,
			cacheReadTokens: 10 * M,
			totalTokens: 13 * M,
		};
		expect(estimateCost(usage, p)).toBe(22);
	});

	it("OpenCode: the total adds reasoning and cache apart, so each is charged once", () => {
		const usage = {
			inputTokens: M,
			outputTokens: 2 * M,
			thoughtTokens: M / 2,
			cacheReadTokens: 10 * M,
			totalTokens: 13.5 * M,
		};
		expect(estimateCost(usage, p)).toBe(27);
	});

	it("Gemini CLI: input already holds cached tokens and thoughts sit apart", () => {
		const usage = {
			inputTokens: 5 * M,
			outputTokens: 2 * M,
			thoughtTokens: M / 2,
			cacheReadTokens: 4 * M,
			totalTokens: 7 * M,
		};
		expect(estimateCost(usage, p)).toBe(26.4);
	});

	it("charges every part once when the total matches no known shape or is missing", () => {
		const parts = {
			inputTokens: M,
			outputTokens: 2 * M,
			thoughtTokens: M / 2,
			cacheReadTokens: 10 * M,
		};
		expect([
			estimateCost({ ...parts, totalTokens: 99 * M }, p),
			estimateCost(parts, p),
		]).toEqual([27, 27]);
	});
});

describe("pricedAs", () => {
	it("names no model for a turn of several, or for a model nobody reported or selected", () => {
		const turn = (model: string, source: "reported" | "selected" | "unknown") => ({
			agent: { value: "codex", source: "reported" as const },
			provider: { value: null, source: "unknown" as const },
			model: { value: model, source },
		});
		expect([
			pricedAs(turn("m", "reported")),
			pricedAs(turn("m", "selected")),
			pricedAs(turn("m", "unknown")),
			pricedAs(turn("mixed", "reported")),
		]).toEqual([{ agent: "codex", model: "m" }, { agent: "codex", model: "m" }, null, null]);
	});
});

describe("The dated price list", () => {
	const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T00:00:00Z`;
	const at = (list: PriceList, d: number) =>
		listPriceAt(list, "codex", "m", new Date(day(d)))?.input ?? null;
	const priced = (input: number) => ({ codex: { m: { input, output: 1 } } });

	it("a turn keeps the price in effect when it ran, and one before the first price takes that one", () => {
		let list = withPrices(null, priced(5), day(10));
		list = withPrices(list, priced(5), day(12));
		list = withPrices(list, priced(7), day(14));

		expect([at(list, 1), at(list, 10), at(list, 13), at(list, 14), at(list, 20)]).toEqual([
			5, 5, 5, 7, 7,
		]);
		expect(list.readAt).toBe(day(14));
		expect(list.agents.codex?.m?.map((p) => p.from)).toEqual([day(10), day(14)]);
	});

	it("an older list changes no known price, and adds a model that was missing", () => {
		const list = withPrices(
			withPrices(null, priced(7), day(14)),
			{ codex: { m: { input: 5, output: 1 }, old: { input: 2, output: 3 } } },
			day(10),
		);

		expect([at(list, 1), at(list, 20), list.readAt]).toEqual([7, 7, day(14)]);
		expect(listPriceAt(list, "codex", "old", new Date(day(20)))).toEqual({
			from: day(10),
			input: 2,
			output: 3,
		});
	});

	it("keeps the price of a model a newer list no longer has", () => {
		const list = withPrices(withPrices(null, priced(5), day(10)), { codex: {} }, day(14));
		expect(at(list, 20)).toBe(5);
	});
});
