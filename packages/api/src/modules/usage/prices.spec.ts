// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ModelPrice } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { estimateCost, matchPrice } from "./prices.js";

const price = {
	agent: "codex",
	provider: null,
	model: "m",
	perMillion: { input: 1, output: 10 },
} as ModelPrice;

describe("estimateCost", () => {
	it("charges thought tokens once when the turn's total shows output already holds them", () => {
		// 1M in, 2M out of which 0.5M reasoning; total 3M = in + out.
		const usage = {
			inputTokens: 1_000_000,
			outputTokens: 2_000_000,
			thoughtTokens: 500_000,
			totalTokens: 3_000_000,
		};
		expect(estimateCost(usage, price)).toBe(21);
	});

	it("charges thought tokens at the output price when they sit outside output", () => {
		const usage = {
			inputTokens: 1_000_000,
			outputTokens: 2_000_000,
			thoughtTokens: 500_000,
			totalTokens: 3_500_000,
		};
		expect(estimateCost(usage, price)).toBe(26);
	});
});

describe("matchPrice with the built-in list", () => {
	const turn = (agent: string, model: string) => ({
		agent: { value: agent, source: "reported" as const },
		provider: { value: null, source: "unknown" as const },
		model: { value: model, source: "reported" as const },
	});
	const catalogue = {
		version: 1 as const,
		updatedAt: "2026-12-23T00:00:00Z",
		harnesses: {
			codex: {
				models: [
					{
						id: "gpt-5.5",
						name: "GPT-5.5",
						status: "current" as const,
						price: { input: 5, output: 30, cacheRead: 0.5 },
					},
					{ id: "no-price", name: "No price", status: "current" as const },
				],
			},
		},
	};

	it("falls back to the catalogue's price for a model you gave none", () => {
		expect(matchPrice([], turn("codex", "gpt-5.5"), catalogue)).toEqual({
			agent: "codex",
			provider: null,
			model: "gpt-5.5",
			perMillion: { input: 5, output: 30, cacheRead: 0.5 },
		});
	});

	it("uses your price over the catalogue's", () => {
		const yours = { ...price, model: "gpt-5.5" };
		expect(matchPrice([yours], turn("codex", "gpt-5.5"), catalogue)).toBe(
			yours,
		);
	});

	it("gives none for a model the catalogue has no price for, or does not list", () => {
		expect([
			matchPrice([], turn("codex", "no-price"), catalogue),
			matchPrice([], turn("codex", "gpt-9"), catalogue),
			matchPrice([], turn("codex", "mixed"), catalogue),
		]).toEqual([null, null, null]);
	});
});
