// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { SubagentSummary } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { seatSubagents } from "./turn-rows";

const agent = (
	n: number,
	state: SubagentSummary["state"],
): SubagentSummary => ({
	sessionId: `s${n}`,
	parentSessionId: null,
	title: `Agent ${n}`,
	state,
	startedAt: `2026-11-05T11:0${n}:00Z`,
	endedAt: state === "running" ? null : `2026-11-05T11:1${n}:00Z`,
});

describe("seatSubagents", () => {
	it("at first draw seats the failed, then the running, newest first, and no finished one", () => {
		expect(
			seatSubagents(
				[],
				[
					agent(1, "completed"),
					agent(2, "running"),
					agent(3, "running"),
					agent(4, "failed"),
				],
				5,
			),
		).toEqual(["s4", "s3", "s2"]);
	});

	it("with no line free, a newcomer takes a finished one's line and moves no other", () => {
		expect(
			seatSubagents(
				["s1", "s2", "s3"],
				[
					agent(1, "running"),
					agent(2, "completed"),
					agent(3, "running"),
					agent(4, "running"),
				],
				3,
			),
		).toEqual(["s1", "s4", "s3"]);
	});

	it("with every line on a running one, a failure takes a line and a newcomer does not", () => {
		const running = [agent(1, "running"), agent(2, "running")];
		expect(
			seatSubagents(["s1", "s2"], [...running, agent(3, "failed")], 2),
		).toEqual(["s3", "s2"]);
		expect(
			seatSubagents(["s1", "s2"], [...running, agent(3, "running")], 2),
		).toEqual(["s1", "s2"]);
	});
});
