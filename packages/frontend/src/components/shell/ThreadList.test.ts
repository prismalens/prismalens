// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadRow as FeedRow,
	ThreadUnit,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { ORIGIN_WORD, STATE_WORD, unitRow, unitState } from "./ThreadList";

const at = (m: number) => new Date(Date.UTC(2026, 10, 4, 12, m)).toISOString();
const thread = (p: Partial<FeedRow>) =>
	({
		id: crypto.randomUUID(),
		scheduleId: null,
		repositoryId: null,
		kind: "chat",
		status: "completed",
		title: "Why is the cart slow?",
		rootCause: null,
		triggerType: "manual",
		section: "settled",
		lastActivityAt: at(5),
		lastVisitedAt: null,
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		createdAt: at(1),
		startedAt: at(1),
		awaitingApprovalAt: null,
		...p,
	}) as FeedRow;
const unit = (threads: FeedRow[]) =>
	({
		section: threads[0]?.section ?? "settled",
		threads,
	}) as ThreadUnit;

describe("one state per row (#1020)", () => {
	it("ranks an ask above a failure above a run above a finding", () => {
		const ask = thread({ status: "running", awaitingApprovalAt: at(4) });
		const failed = thread({ status: "failed", unseen: true });
		const live = thread({ status: "running" });
		const found = thread({ unseen: true, rootCause: "Index dropped" });
		expect(unitState([found, live, failed, ask])).toBe("asks");
		expect(unitState([found, live, failed])).toBe("failed");
		expect(unitState([found, live])).toBe("working");
		expect(unitState([found])).toBe("ready");
	});
	it("marks an unread answer new and a read one quiet", () => {
		expect(unitState([thread({ unseen: true })])).toBe("new");
		expect(unitState([thread({})])).toBe(null);
	});
	it("says what each state is in words", () => {
		expect(STATE_WORD).toEqual({
			asks: "Approval needed",
			failed: "Failed",
			limited: "Limited",
			working: "Working",
			ready: "Likely cause",
			new: "New",
		});
	});
});

describe("feed rows (#1020)", () => {
	it("opens a project thread on its own page, named by its project", () => {
		const t = thread({ repositoryId: "r1", projectName: "payments-api" });
		const row = unitRow(unit([t]));
		expect(row.link).toEqual({ to: "/threads/$id", params: { id: t.id } });
		expect([row.origin, row.project, row.title]).toEqual([
			"you",
			"payments-api",
			"Why is the cart slow?",
		]);
	});
	it("marks a settled unit, which Recents leaves to the Threads page", () => {
		expect(unitRow(unit([thread({ section: "settled" })])).settled).toBe(true);
		expect(unitRow(unit([thread({ section: "active" })])).settled).toBe(false);
	});
	it("opens a schedule's run on its thread page", () => {
		const t = thread({ scheduleId: "s1", kind: "chat" });
		const row = unitRow(unit([t]));
		expect(ORIGIN_WORD[row.origin]).toBe("Scheduled");
		expect(row.link).toEqual({ to: "/threads/$id", params: { id: t.id } });
	});
});
