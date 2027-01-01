// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { sessionConfigLine } from "./thread-events";

it.each([
	["fast", { accepted: true }, "Fast is on"],
	[
		"fast",
		{ accepted: false, offered: false },
		"This model has no Fast, so it runs at standard speed",
	],
	["fast", { accepted: false }, "The agent did not confirm Fast"],
	["standard", { accepted: true }, "Standard speed"],
	["standard", { accepted: false }, "The agent kept its own speed"],
] as const)("says what became of speed %s when the agent answered %j", (value, answer, line) => {
	expect(sessionConfigLine({ option: "speed", value, ...answer })).toBe(line);
});

it.each([
	[{ inForce: "High" }, "This model has no ultra effort, so it runs at High"],
	[{}, "This model has no ultra effort, so none was set"],
])("says what runs instead of an effort the model lacks, given %j", (now, line) => {
	expect(
		sessionConfigLine({
			option: "effort",
			value: "ultra",
			accepted: false,
			offered: false,
			...now,
		}),
	).toBe(line);
});
