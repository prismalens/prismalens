// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { listPricesOf } from "./models-dev.js";

describe("prices out of a models.dev snapshot", () => {
	it("keeps each agent's own providers under the ids the agent uses, and skips a price it cannot read", () => {
		const cost = { input: 1, output: 2, cache_read: 0.1, cache_write: 1.25 };
		expect(
			listPricesOf({
				openai: {
					models: {
						good: { cost },
						negative: { cost: { input: -1, output: 2 } },
						text: { cost: { input: "1", output: 2 } },
						none: {},
					},
				},
				opencode: { models: { free: { cost: { input: 0, output: 0 } } } },
				elsewhere: { models: { good: { cost } } },
			}),
		).toEqual({
			codex: { good: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 } },
			opencode: { "opencode/free": { input: 0, output: 0 } },
		});
	});

	it("answers null for anything without a price", () => {
		expect(
			[null, "down for maintenance", [], {}, { openai: { models: {} } }, { openai: { models: { m: {} } } }].map(
				listPricesOf,
			),
		).toEqual([null, null, null, null, null, null]);
	});
});
