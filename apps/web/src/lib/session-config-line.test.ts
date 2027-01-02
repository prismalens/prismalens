// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { sessionConfigLine } from "./thread-events";

const named = { optionName: "Fast mode", valueName: "Ultrafast" };

it.each([
	[{ accepted: true, ...named }, "Fast mode: Ultrafast"],
	[{ accepted: true }, "Speed: ultrafast"],
	[
		{ accepted: false, ...named },
		"The agent did not confirm Fast mode: Ultrafast",
	],
	[
		{ accepted: false, offered: false, inForce: "Standard" },
		"This model doesn't offer the speed asked for, so it runs at Standard",
	],
	[
		{ accepted: false, offered: false },
		"This model doesn't offer the speed asked for, so none was set",
	],
] as const)("says by the agent's own names what became of a speed, given %j", (answer, line) => {
	expect(
		sessionConfigLine({ option: "speed", value: "ultrafast", ...answer }),
	).toBe(line);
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
