// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { isStopMessage, messageEndLine } from "./run-end-line";

describe("end-line sentences (#673 w59, DESIGN §3)", () => {
	it("a follow-up's own end: a stop at its time, else the agent's sentence", () => {
		expect(isStopMessage("thread cancelled")).toBe(true);
		expect(messageEndLine("thread cancelled", "2026-10-08T17:40:00Z")).toMatch(/^Stopped by you at \d{1,2}:\d{2}/);
		expect(messageEndLine("the agent crashed.", null)).toBe("The agent stopped: the agent crashed. Reply to try again.");
	});
});
