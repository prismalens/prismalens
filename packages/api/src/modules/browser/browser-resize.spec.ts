// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BrowserResizeInputSchema } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";

describe("BrowserResizeInputSchema", () => {
	it("accepts integer dimensions within 200..4096 by 150..4096", () => {
		expect(
			BrowserResizeInputSchema.parse({
				id: "th-1",
				tab: "t1",
				width: 200,
				height: 150,
			}),
		).toEqual({ id: "th-1", tab: "t1", width: 200, height: 150 });

		expect(
			BrowserResizeInputSchema.parse({
				id: "th-1",
				tab: "t1",
				width: 4096,
				height: 4096,
			}),
		).toEqual({ id: "th-1", tab: "t1", width: 4096, height: 4096 });
	});

	it("rejects out-of-range or non-integer dimensions", () => {
		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: 199,
				height: 150,
			}).success,
		).toBe(false);
		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: 200,
				height: 149,
			}).success,
		).toBe(false);
		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: 4097,
				height: 400,
			}).success,
		).toBe(false);
		expect(
			BrowserResizeInputSchema.safeParse({
				id: "th-1",
				tab: "t1",
				width: 400.5,
				height: 300,
			}).success,
		).toBe(false);
	});
});
