// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	WorkflowStatusSchema,
} from "./common.js";
import {
	latestRun,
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

	it("says what a run is doing in the run's own words, apart from the incident", () => {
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

describe("latestRun (#673: runs as threads)", () => {
	const incident = {
		investigations: [
			{ id: "chat-new", kind: "chat", createdAt: "2026-10-07T12:00:00Z" },
			{ id: "inv", kind: "report", createdAt: "2026-10-07T10:00:00Z" },
			{ id: "legacy", createdAt: "2026-10-07T09:00:00Z" },
		],
	};

	it("is the newest of any kind by default", () => {
		expect(latestRun(incident)?.id).toBe("chat-new");
	});

	it("filters by kind, and a row without one is a chat", () => {
		expect(latestRun(incident, { kind: "chat" })?.id).toBe("chat-new");
		const reportNewest = {
			investigations: [
				{ id: "old-report", kind: "report", createdAt: "2026-10-07T12:00:00Z" },
				{ id: "older-chat", kind: "chat", createdAt: "2026-10-07T10:00:00Z" },
			],
		};
		expect(latestRun(reportNewest, { kind: "chat" })?.id).toBe("older-chat");
		expect(
			latestRun(
				{ investigations: [incident.investigations[2]] },
				{ kind: "chat" },
			)?.id,
		).toBe("legacy");
		expect(latestRun({ investigations: [] }, { kind: "chat" })).toBeNull();
	});
});
