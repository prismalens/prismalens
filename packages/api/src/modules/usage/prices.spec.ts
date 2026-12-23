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

describe("estimateCost, by each adapter's token shape", () => {
	// Prices per million: input 1, output 10, cache read 0.1, cache write 2.
	const p = {
		...price,
		perMillion: { input: 1, output: 10, cacheRead: 0.1, cacheWrite: 2 },
	} as ModelPrice;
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
		// total = input + output; 4M of the 5M input were cache reads.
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
