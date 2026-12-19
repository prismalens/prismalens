// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	ThreadRow as FeedRow,
	IncidentWithRelations,
	ThreadUnit,
} from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { isPlainChat } from "@/lib/trigger";
import { ORIGIN_WORD, STATE_WORD, unitRow, unitState } from "./ThreadList";

const at = (m: number) => new Date(Date.UTC(2026, 10, 4, 12, m)).toISOString();
type Alert = NonNullable<IncidentWithRelations["alerts"]>[number];

const alert = (source: string) =>
	({ id: "a", status: "triggered", source, triggeredAt: at(0) }) as Alert;
const incident = (p: Partial<IncidentWithRelations>) =>
	({
		id: crypto.randomUUID(),
		number: 1,
		title: "Checkout slow",
		status: "investigating",
		severity: "high",
		triggeredAt: at(0),
		alertCount: 0,
		alerts: [],
		investigations: [],
		...p,
	}) as IncidentWithRelations;

const thread = (p: Partial<FeedRow>) =>
	({
		id: crypto.randomUUID(),
		incidentId: null,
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
		incident: null,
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
		expect([row.origin, row.service, row.title]).toEqual([
			"you",
			"payments-api",
			"Why is the cart slow?",
		]);
	});
	it("marks a settled unit, which Recents leaves to the Threads page", () => {
		expect(unitRow(unit([thread({ section: "settled" })])).settled).toBe(true);
		expect(unitRow(unit([thread({ section: "active" })])).settled).toBe(false);
	});
	it("names an untitled case run by its case and opens it on the case's conversation", () => {
		const t = thread({ incidentId: "i1", title: null, kind: "report" });
		const row = unitRow({
			section: "active",
			incident: {
				id: "i1",
				number: 7,
				title: "Gateway 502 spike",
				severity: "high",
				status: "investigating",
			},
			threads: [t],
		} as ThreadUnit);
		expect(row.title).toBe("Gateway 502 spike");
		expect(row.link).toEqual({
			to: "/incidents/$id/conversation",
			params: { id: "i1" },
			search: { thread: t.id },
		});
	});
	it("opens a schedule's run on its thread page", () => {
		const t = thread({ scheduleId: "s1", kind: "report" });
		const row = unitRow(unit([t]));
		expect(ORIGIN_WORD[row.origin]).toBe("Scheduled");
		expect(row.link).toEqual({ to: "/threads/$id", params: { id: t.id } });
	});
});

describe("plain chats started from Home (#1020 D10)", () => {
	const chat = (p: Partial<IncidentWithRelations>) =>
		incident({ tags: ["chat"], ...p } as Partial<IncidentWithRelations>);
	it("is a chat only with the tag and no alert behind it", () => {
		expect(isPlainChat(chat({}))).toBe(true);
		expect(isPlainChat(incident({}))).toBe(false);
		expect(
			isPlainChat(chat({ alertCount: 1, alerts: [alert("prometheus")] })),
		).toBe(false);
	});
});
