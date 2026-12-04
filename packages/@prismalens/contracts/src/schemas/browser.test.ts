// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	BROWSER_VIEWPORT_LIMITS,
	BrowserResizeInputSchema,
} from "./browser.js";

describe("BROWSER_VIEWPORT_LIMITS and BrowserResizeInputSchema", () => {
	it("exports viewport min/max limits and validates resize inputs against them", () => {
		expect(BROWSER_VIEWPORT_LIMITS).toEqual({
			width: { min: 200, max: 4096 },
			height: { min: 150, max: 4096 },
		});

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: BROWSER_VIEWPORT_LIMITS.width.min,
				height: BROWSER_VIEWPORT_LIMITS.height.min,
			}).success,
		).toBe(true);

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: BROWSER_VIEWPORT_LIMITS.width.max,
				height: BROWSER_VIEWPORT_LIMITS.height.max,
			}).success,
		).toBe(true);

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: BROWSER_VIEWPORT_LIMITS.width.min - 1,
				height: BROWSER_VIEWPORT_LIMITS.height.min,
			}).success,
		).toBe(false);

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: BROWSER_VIEWPORT_LIMITS.width.min,
				height: BROWSER_VIEWPORT_LIMITS.height.min - 1,
			}).success,
		).toBe(false);

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: BROWSER_VIEWPORT_LIMITS.width.max + 1,
				height: BROWSER_VIEWPORT_LIMITS.height.max,
			}).success,
		).toBe(false);

		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: 5000,
				height: 5000,
			}).success,
		).toBe(false);
	});
});
