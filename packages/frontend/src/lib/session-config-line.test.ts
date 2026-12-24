// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { sessionConfigLine } from "./investigation-events";

it.each([
	["fast", true, "Fast is on"],
	["fast", false, "This model has no Fast, so it runs at standard speed"],
	["standard", true, "Standard speed"],
	["standard", false, "The agent kept its own speed"],
])("says what became of speed %s when accepted is %s", (value, accepted, line) => {
	expect(sessionConfigLine({ option: "speed", value, accepted })).toBe(line);
});
