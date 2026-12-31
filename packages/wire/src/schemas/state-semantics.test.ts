// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	WorkflowStatusSchema,
} from "./common.js";
import {
	isRunStateLive,
	isWorkflowLive,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	runState,
	TERMINAL_WORKFLOW_STATUSES,
	WORKFLOW_STATUS_PHASE,
} from "./state-semantics.js";

describe("state semantics", () => {
	it("declares a meaning for every enum value", () => {
		expect(Object.keys(WORKFLOW_STATUS_PHASE).sort()).toEqual(
			[...WorkflowStatusSchema.options].sort(),
		);
	});

	it("splits run statuses into live and terminal with nothing left over", () => {
		expect([...LIVE_WORKFLOW_STATUSES, ...TERMINAL_WORKFLOW_STATUSES].sort()).toEqual(
			[...WorkflowStatusSchema.options].sort(),
		);
		expect(LIVE_WORKFLOW_STATUSES).toEqual(["pending", "running"]);
		expect(TERMINAL_WORKFLOW_STATUSES).toEqual(["completed", "failed", "cancelled"]);
		expect(isWorkflowLive("running")).toBe(true);
		expect(isWorkflowTerminal("cancelled")).toBe(true);
		expect(isWorkflowTerminal("running")).toBe(false);
	});

	it("says what a run is doing in the run's own words, apart from its thread", () => {
		expect(runState("pending")).toBe("starting");
		expect(runState("running")).toBe("starting");
		expect(runState("running", { hasEvents: true })).toBe("working");
		expect(runState("running", { hasEvents: true, stopRequested: true })).toBe(
			"stopping",
		);
		expect(runState("cancelled")).toBe("stopped");
		expect(runState("failed")).toBe("failed");
		expect(runState("completed")).toBe("done");
		expect(isRunStateLive("stopping")).toBe(true);
		expect(isRunStateLive("stopped")).toBe(false);
	});
});
