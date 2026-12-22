// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	ProposalChangeSchema,
	THREAD_TREE_DEFAULTS,
	THREAD_TREE_RANGES,
	ThreadTreeSettingsSchema,
} from "./thread-tree.js";
import { startedByLine, withoutStartedByLine } from "./thread-tree-values.js";

const setting = (key: string, value: string | number) => ({
	kind: "setting" as const,
	key,
	value,
});

describe("a proposal to change a threads setting", () => {
	it("takes every value the setting itself takes, bounds included", () => {
		for (const [key, { min, max }] of Object.entries(THREAD_TREE_RANGES)) {
			expect(ProposalChangeSchema.safeParse(setting(key, min)).success).toBe(true);
			expect(ProposalChangeSchema.safeParse(setting(key, max)).success).toBe(true);
		}
		expect(ProposalChangeSchema.safeParse(setting("turnsPerDay", 200)).success).toBe(true);
		expect(ProposalChangeSchema.safeParse(setting("pairPerDay", 200)).success).toBe(true);
	});

	it("refuses a value outside the setting's range, naming the range", () => {
		const bad = ProposalChangeSchema.safeParse(setting("turnsPerDay", 10001));
		expect(bad.success).toBe(false);
		expect(bad.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([
			["value", "turnsPerDay takes a value from 10 to 10000."],
		]);
		const low = ProposalChangeSchema.safeParse(setting("children", 0));
		expect(low.error?.issues.map((i) => i.message)).toEqual([
			"children takes a value from 1 to 20.",
		]);
		const pair = ProposalChangeSchema.safeParse(setting("pairPerDay", 1001));
		expect(pair.error?.issues.map((i) => i.message)).toEqual([
			"pairPerDay takes a value from 2 to 1000.",
		]);
	});

	it("still takes a word for agentsStartThreads", () => {
		expect(
			ProposalChangeSchema.safeParse(setting("agentsStartThreads", "ask")).success,
		).toBe(true);
	});

	it("keeps the settings schema on the same ranges, defaults included", () => {
		expect(THREAD_TREE_DEFAULTS.pairPerDay).toBe(200);
		expect(THREAD_TREE_DEFAULTS.turnsPerDay).toBe(1000);
		expect(ThreadTreeSettingsSchema.safeParse(THREAD_TREE_DEFAULTS).success).toBe(true);
		const max = {
			...THREAD_TREE_DEFAULTS,
			turnsPerDay: THREAD_TREE_RANGES.turnsPerDay.max,
			pairPerDay: THREAD_TREE_RANGES.pairPerDay.max,
		};
		expect(ThreadTreeSettingsSchema.safeParse(max).success).toBe(true);
		expect(
			ThreadTreeSettingsSchema.safeParse({
				...THREAD_TREE_DEFAULTS,
				pairPerDay: THREAD_TREE_RANGES.pairPerDay.max + 1,
			}).success,
		).toBe(false);
	});
});

describe("a started thread's opening line", () => {
	it.each([true, false])("is left out of the brief a person reads, when reports is %s", (reports) => {
		const line = startedByLine("Check (the) cart", "/threads/t-1", reports);
		expect(withoutStartedByLine(`${line}\n\nFind the cause.`)).toBe("Find the cause.");
	});

	it("keeps a text that only starts like one", () => {
		const text = "Started by me (/threads/t-1). Find the cause.";
		expect(withoutStartedByLine(text)).toBe(text);
	});
});
