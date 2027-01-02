// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { turnMessages } from "./turn-messages.js";

const turn = (over: Partial<Parameters<typeof turnMessages>[0]> = {}) =>
	turnMessages({
		ids: ["m1", "m2"],
		sent: true,
		outcome: "done",
		shuttingDown: false,
		again: null,
		inTurn: true,
		...over,
	});

describe("the messages a turn carried, once it ended", () => {
	it("are done with a turn the agent ended", () => {
		expect(turn()).toEqual({ to: "close", cause: "done" });
	});

	it("are stopped with a turn that was stopped", () => {
		expect(turn({ outcome: "stopped" })).toEqual({
			to: "close",
			cause: "stopped",
		});
	});

	it("are failed with a turn that failed for a cause no wake resumes", () => {
		expect(turn({ outcome: "failed" })).toEqual({
			to: "close",
			cause: "failed",
		});
	});

	it.each([
		"usage_limit",
		"rate_limited",
		"overloaded",
		"out_of_credit",
		"key_rejected",
		"spend_cap",
	] as const)("stay cut for the resume after a provider stop (%s)", (mode) => {
		expect(turn({ outcome: "failed", failure: { mode } })).toEqual({
			to: "close",
			cause: "usage_limit",
		});
	});

	it("wait in line again when the prompt never went", () => {
		expect(turn({ sent: false, outcome: "stopped" })).toEqual({
			to: "give_back",
			ids: ["m1", "m2"],
		});
	});

	it("leave a cut message the run sends again cut when the prompt never went", () => {
		expect(turn({ sent: false, outcome: "stopped", again: "m1" })).toEqual({
			to: "give_back",
			ids: ["m2"],
		});
	});

	it("are left as they are while PrismaLens closes", () => {
		expect(turn({ sent: false, shuttingDown: true })).toEqual({
			to: "leave",
		});
	});

	it("are left as they are when no turn of the run started", () => {
		expect(turn({ inTurn: false })).toEqual({ to: "leave" });
	});
});
