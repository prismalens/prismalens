// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it, vi } from "vitest";
import {
	PrioritySchema,
	RecommendationPrioritySchema,
	SeveritySchema,
	WorkflowStatusSchema,
} from "./common.js";
import {
	awaitingApproval,
	latestRun,
	liveRun,
	isRunStateLive,
	isWorkflowLive,
	isWorkflowTerminal,
	LIVE_WORKFLOW_STATUSES,
	PRIORITY_WEIGHT,
	runState,
	RECOMMENDATION_PRIORITY_WEIGHT,
	SEVERITY_WEIGHT,
	TERMINAL_WORKFLOW_STATUSES,
	WORKFLOW_STATUS_PHASE,
} from "./state-semantics.js";

describe("state semantics", () => {
	it("declares a meaning for every enum value", () => {
		expect(Object.keys(SEVERITY_WEIGHT).sort()).toEqual(
			[...SeveritySchema.options].sort(),
		);
		expect(Object.keys(PRIORITY_WEIGHT).sort()).toEqual(
			[...PrioritySchema.options].sort(),
		);
		expect(Object.keys(RECOMMENDATION_PRIORITY_WEIGHT).sort()).toEqual(
			[...RecommendationPrioritySchema.options].sort(),
		);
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

describe("liveRun picks the live row, not the newest (#673 w59, OBJ-014)", () => {
	it("finds a resumed older row while newer ones have ended", () => {
		const incident = {
			investigations: [
				{ id: "new-done", status: "completed", createdAt: "2026-10-08T12:00:00Z" },
				{ id: "old-live", status: "running", createdAt: "2026-10-08T09:00:00Z" },
			],
		};
		expect(latestRun(incident)?.id).toBe("new-done");
		expect(liveRun(incident)?.id).toBe("old-live");
	});

	it("is null when nothing is live, pending included as live", () => {
		expect(liveRun({ investigations: [{ id: "a", status: "failed", createdAt: "2026-10-08T09:00:00Z" }] })).toBeNull();
		expect(liveRun({ investigations: [{ id: "p", status: "pending", createdAt: "2026-10-08T09:00:00Z" }] })?.id).toBe("p");
		expect(liveRun({})).toBeNull();
	});

	it("two live rows from old data: the newest, and the caller hears of it once", () => {
		const onMany = vi.fn();
		const incident = {
			investigations: [
				{ id: "older", status: "running", createdAt: "2026-10-08T09:00:00Z" },
				{ id: "newer", status: "pending", createdAt: "2026-10-08T10:00:00Z" },
			],
		};
		expect(liveRun(incident, onMany)?.id).toBe("newer");
		expect(onMany).toHaveBeenCalledTimes(1);
		expect(onMany.mock.calls[0]?.[0]).toHaveLength(2);
	});
});

describe("awaitingApproval (#673 w21)", () => {
	it("is true only when the live run has awaitingApprovalAt", () => {
		expect(
			awaitingApproval({
				investigations: [
					{
						status: "completed",
						createdAt: "2026-10-08T12:00:00Z",
						awaitingApprovalAt: "2026-10-08T11:50:00Z",
					},
				],
			}),
		).toBe(false);
		expect(
			awaitingApproval({
				investigations: [
					{
						status: "running",
						createdAt: "2026-10-08T12:00:00Z",
						awaitingApprovalAt: "2026-10-08T12:05:00Z",
					},
				],
			}),
		).toBe(true);
		expect(
			awaitingApproval({
				investigations: [
					{
						status: "running",
						createdAt: "2026-10-08T12:00:00Z",
						awaitingApprovalAt: null,
					},
				],
			}),
		).toBe(false);
	});
});

