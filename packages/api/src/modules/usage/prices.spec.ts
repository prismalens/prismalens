// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ModelPrice } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { estimateCost } from "./prices.js";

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
