// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { BranchPrefixSchema, UpdateProjectSettingsSchema } from "@prismalens/contracts";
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

	it.each(["a..b", "a b", "-x", "x.lock", "a//b", "_team", "team/_x"])("refuses %j", (input) => {
		const result = BranchPrefixSchema.safeParse(input);
		expect(result.error?.issues.map((i) => i.message)).toEqual([
			"Letters, numbers, dots, dashes and slashes, as git allows in a branch name",
		]);
	});
});

describe("saving a project's branch prefix", () => {
	it("refuses one that starts a part with an underscore, as a thread's branch name could not use it", () => {
		const result = UpdateProjectSettingsSchema.safeParse({
			id: "00000000-0000-4000-8000-000000000001",
			revision: 1,
			set: { branchPrefix: "_team" },
		});
		expect(result.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
			["set.branchPrefix", "Letters, numbers, dots, dashes and slashes, as git allows in a branch name"],
		]);
	});
});
