// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { PR_TOLERANCE, verdict } from "./scripts/entry-budget-verdict.mjs";

describe("the first-paint budget's PR tolerance", () => {
	it("is 5% of the budget", () => {
		expect(PR_TOLERANCE).toBe(0.05);
	});
});

describe("verdict, on a PR (5% tolerance)", () => {
	it.each([
		["under the budget", 999, "ok"],
		["exactly at the budget", 1000, "ok"],
		["one byte over the budget", 1001, "warn"],
		["exactly 5% over the budget", 1050, "warn"],
		["one byte past 5% over the budget", 1051, "over"],
		["far past the budget", 5000, "over"],
	])("reads %s (%i of 1000) as %s", (_name, measured, expected) => {
		expect(verdict(measured, 1000, PR_TOLERANCE)).toBe(expected);
	});

	it("reads a share budget's tiny overrun as a warning and a larger one as over", () => {
		expect(verdict(0.2, 0.2, PR_TOLERANCE)).toBe("ok");
		expect(verdict(0.21, 0.2, PR_TOLERANCE)).toBe("warn");
		expect(verdict(0.211, 0.2, PR_TOLERANCE)).toBe("over");
	});
});

describe("verdict, on a release (no tolerance)", () => {
	it.each([
		["exactly at the budget", 1000, "ok"],
		["one byte over the budget", 1001, "over"],
		["exactly 5% over the budget", 1050, "over"],
	])("reads %s (%i of 1000) as %s", (_name, measured, expected) => {
		expect(verdict(measured, 1000, 0)).toBe(expected);
	});
});

describe("verdict, on a zero budget (the zod budgets)", () => {
	it.each([
		{ name: "nothing measured", measured: 0, tolerance: 0.05, expected: "ok" },
		{ name: "one byte on a PR", measured: 1, tolerance: 0.05, expected: "over" },
		{ name: "one byte on a release", measured: 1, tolerance: 0, expected: "over" },
		{ name: "many bytes on a PR", measured: 5000, tolerance: 0.05, expected: "over" },
	])("reads $name as $expected without a warning", ({ measured, tolerance, expected }) => {
		expect(verdict(measured, 0, tolerance)).toBe(expected);
	});
});
