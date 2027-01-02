// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	sentAgain,
	storesMessage,
	waitsFirstInLine,
	waitsFor,
} from "./line-send.js";

describe("a message sent again under an id the line knows", () => {
	it.each(["waiting", "handed_over"])("is the one the line still has while it is %s", (state) => {
		expect(sentAgain(state)).toBe("has");
	});

	it.each(["read", "unsure", "not_sent", "taken_back"])("is over once it is %s", (state) => {
		expect(sentAgain(state)).toBe("over");
	});
});

describe("whether the line stores a message", () => {
	it("stores it when the line takes what is sent now", () => {
		expect(
			storesMessage({ takes: true, mode: "now", limitResumes: false }),
		).toBe(true);
	});

	it("stores a queued message for a scheduled limit resume", () => {
		expect(
			storesMessage({ takes: false, mode: "queue", limitResumes: true }),
		).toBe(true);
	});

	it("does not keep a Send now for a limit's resume: it starts the thread", () => {
		expect(
			storesMessage({ takes: false, mode: "now", limitResumes: true }),
		).toBe(false);
	});

	it("leaves the message to start a free thread", () => {
		expect(
			storesMessage({ takes: false, mode: "queue", limitResumes: false }),
		).toBe(false);
	});
});

describe("a Send now on a thread that works", () => {
	const agent = { byPerson: false, held: false, inAgentCutIn: false };

	it("stops the turn for an agent when nothing is in its way", () => {
		expect(waitsFirstInLine(agent)).toBe(false);
	});

	it("waits first in line for an agent while the line is held", () => {
		expect(waitsFirstInLine({ ...agent, held: true })).toBe(true);
	});

	it("waits first in line while another agent's Send now runs the turn", () => {
		expect(waitsFirstInLine({ ...agent, inAgentCutIn: true })).toBe(true);
	});

	it("stops the turn for a person whatever holds the line", () => {
		expect(
			waitsFirstInLine({ byPerson: true, held: true, inAgentCutIn: true }),
		).toBe(false);
	});
});

describe("what a waiting message is told it waits for", () => {
	const sentNow = {
		held: false,
		sentNow: true,
		asking: false,
		inAgentCutIn: false,
		stillWaits: true,
	};

	it("is the hold, when the line is held", () => {
		expect(waitsFor({ ...sentNow, held: true, asking: true })).toBe("paused");
	});

	it("is its turn, for a message that was not sent now", () => {
		expect(
			waitsFor({ ...sentNow, sentNow: false, asking: true, inAgentCutIn: true }),
		).toBe("turn");
	});

	it("is the open question, for a Send now", () => {
		expect(waitsFor({ ...sentNow, asking: true, inAgentCutIn: true })).toBe(
			"question",
		);
	});

	it("is another agent's Send now that runs the turn", () => {
		expect(waitsFor({ ...sentNow, inAgentCutIn: true })).toBe("cut_in");
	});

	it("is its turn when no agent's Send now runs", () => {
		expect(waitsFor(sentNow)).toBe("turn");
	});

	it("is nothing once the turn that runs is its own", () => {
		expect(
			waitsFor({ ...sentNow, inAgentCutIn: true, stillWaits: false }),
		).toBeNull();
	});
});
