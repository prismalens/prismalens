// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { saidOfCall } from "./said.js";

describe("saidOfCall", () => {
	it("is the agent's account of the call on one line, from any of its three fields", () => {
		for (const key of ["description", "justification", "reason"])
			expect(
				saidOfCall({ rawInput: { command: "ls", [key]: "List\n  files" } }),
			).toBe("List files");
	});

	it("is null when there is none, or it only repeats the command", () => {
		expect(saidOfCall({ rawInput: { command: "ls" } })).toBe(null);
		expect(saidOfCall({ rawInput: { command: "ls", reason: "ls" } })).toBe(null);
		expect(saidOfCall(undefined)).toBe(null);
	});

	it("keeps 500 characters", () => {
		expect(saidOfCall({ rawInput: { reason: "a".repeat(600) } })).toBe(
			"a".repeat(500),
		);
	});
});
