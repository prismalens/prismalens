// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { runElapsed } from "./run-elapsed";

const T0 = Date.parse("2026-10-09T14:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const base = (s: number) => ({
	runId: "00000000-0000-0000-0000-000000000001",
	branchId: "run",
	path: [],
	seq: 1,
	label: null,
	ts: at(s),
});

describe("runElapsed leaves out the time PrismaLens was off (#1010 N5)", () => {
	const run = {
		status: "completed",
		createdAt: at(0),
		startedAt: at(0),
		completedAt: at(3600),
	};
	const restart = (stopped: number, resumed: number) =>
		({
			kind: "operator_message" as const,
			...base(resumed),
			text: "PrismaLens stopped and started again.",
			mode: "queue" as const,
			delivered: true,
			via: {
				harness: "claude-code",
				model: null,
				accessLevel: null,
				restart: { stoppedAt: at(stopped), resumedAt: at(resumed), by: "auto" },
			},
		}) as CanonicalEvent;

	it("counts the whole run when it never restarted", () => {
		expect(runElapsed(run, null, [])).toBe(3600);
		expect(runElapsed(run, null)).toBe(3600);
	});

	it("leaves out one stopped-to-resumed gap", () => {
		expect(runElapsed(run, null, [restart(60, 3000)])).toBe(660);
	});

	it("leaves out two gaps", () => {
		expect(
			runElapsed(run, null, [restart(60, 1000), restart(1100, 3000)]),
		).toBe(760);
	});
});
