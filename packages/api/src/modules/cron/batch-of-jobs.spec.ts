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
});
