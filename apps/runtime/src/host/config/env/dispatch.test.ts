// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { dispatchSchema } from "./dispatch.js";

describe("dispatch schema", () => {
	it("leaves the concurrency cap unset when the env is absent", () => {
		const result = dispatchSchema.safeParse({});
		expect(result).toEqual({ success: true, data: {} });
	});

	it("rejects a concurrency below 1", () => {
		const result = dispatchSchema.safeParse({
			PRISMALENS_DISPATCH_CONCURRENCY: "0",
		});
		expect(result.success).toBe(false);
	});

	it("takes any number a person sets", () => {
		const result = dispatchSchema.safeParse({
			PRISMALENS_DISPATCH_CONCURRENCY: "5000",
		});
		expect(result).toEqual({ success: true, data: { PRISMALENS_DISPATCH_CONCURRENCY: 5000 } });
	});
});
