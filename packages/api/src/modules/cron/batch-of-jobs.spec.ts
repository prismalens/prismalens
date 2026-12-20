// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { batchOfJobs } from "./cron.service.js";

describe("batchOfJobs", () => {
	it.each<[string, string[], string[]]>([
		["all jobs when none is a command", ["a", "b"], ["a", "b"]],
		["a leading command alone", ["/compact", "a"], ["/compact"]],
		["only the jobs before a later command", ["a", "b", "/compact", "c"], ["a", "b"]],
		["the first of two commands", ["/compact", "/review"], ["/compact"]],
	])("takes %s", (_, due, taken) => {
		expect(batchOfJobs(due.map((prompt) => ({ prompt }))).map((j) => j.prompt)).toEqual(taken);
	});

	// [name, [prompt, minute due][], expected prompts]
	it.each<[string, [string, number][], string[]]>([
		["the text job when a command is due at the same instant", [["/compact", 5], ["a", 5]], ["a"]],
		["an older command alone, ahead of a later text job", [["/compact", 1], ["a", 2]], ["/compact"]],
		[
			"every text job when a command is due at the same instant",
			[["/compact", 5], ["a", 5], ["b", 5]],
			["a", "b"],
		],
	])("takes %s", (_, due, taken) => {
		const jobs = due.map(([prompt, minute]) => ({
			prompt,
			pendingSince: new Date(Date.UTC(2026, 0, 1, 0, minute)),
		}));
		expect(batchOfJobs(jobs).map((j) => j.prompt)).toEqual(taken);
	});
});
