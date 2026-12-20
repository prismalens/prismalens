// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BranchPrefixSchema } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";

describe("branch prefix", () => {
	it.each([
		["sumit", "sumit"],
		["team/sumit", "team/sumit"],
		["/team/sumit/", "team/sumit"],
		["//sumit//", "sumit"],
		["", ""],
	])("accepts %j as %j", (input, stored) => {
		expect(BranchPrefixSchema.parse(input)).toBe(stored);
	});

	it.each(["a..b", "a b", "-x", "x.lock", "a//b"])("refuses %j", (input) => {
		const result = BranchPrefixSchema.safeParse(input);
		expect(result.error?.issues.map((i) => i.message)).toEqual([
			"Letters, numbers, dots, dashes and slashes, as git allows in a branch name",
		]);
	});
});
