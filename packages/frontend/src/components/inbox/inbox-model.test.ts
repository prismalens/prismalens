// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { formatClock } from "@/lib/format-time";
import {
	actionsOf,
	firingOf,
	firingSeries,
	groupNeeds,
	NEED_GROUPS,
	needOf,
	reasonOf,
	rowStateOf,
	sparkPoints,
	workingOf,
} from "./inbox-model";

const NOW = Date.parse("2026-10-10T12:00:00Z");
const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

type Run = NonNullable<IncidentWithRelations["investigations"]>[number];
type Alert = NonNullable<IncidentWithRelations["alerts"]>[number];

function run(p: Partial<Run>): Run {
	return {
		id: crypto.randomUUID(),
		status: "completed",
		kind: "investigation",
		rootCause: null,
		createdAt: at(2),
		completedAt: at(1.9),
		...p,
	} as Run;
}

function alert(p: Partial<Alert>): Alert {
	return {
		id: crypto.randomUUID(),
		status: "triggered",
		triggeredAt: at(5),
		resolvedAt: null,
		...p,
	} as Alert;
}

function incident(p: Partial<IncidentWithRelations>): IncidentWithRelations {
	return {
		id: crypto.randomUUID(),
		number: 1,
		title: "WalkGrouped",
		status: "investigating",
		severity: "high",
		triggeredAt: at(13),
		alertCount: 1,
		alerts: [alert({})],
		investigations: [],
		...p,
	} as IncidentWithRelations;
}

describe("needOf", () => {
	it("puts a named cause in Finding ready, even while a follow-up runs", () => {
		const i = incident({
			investigations: [
				run({ status: "running", createdAt: at(0.1), completedAt: null }),
				run({ rootCause: "v1.42 sorts notes in Python" }),
			],
		});
		expect(needOf(i)).toBe("ready");
		expect(reasonOf(i, "ready", NOW).tag).toBe("Checking a follow-up.");
	});

	it("leaves an incident out while its first run works", () => {
		const i = incident({
			investigations: [run({ status: "running", completedAt: null })],
		});
		expect(needOf(i)).toBeNull();
	});

	it("does not hide a failed run behind a live chat", () => {
		const i = incident({
			investigations: [
				run({ kind: "chat", status: "running", completedAt: null }),
				run({ status: "failed", error: "rate limit" }),
			],
		});
		expect(needOf(i)).toBe("failed");
	});

	it("keeps an earlier finding standing after a later run stops, as the overview does (#673 w5-22)", () => {
		const i = incident({
			investigations: [
				run({ status: "cancelled", createdAt: at(0.5), completedAt: at(0.4) }),
				run({ rootCause: "commit 097fc82 caps the pool at one connection" }),
			],
		});
		expect(needOf(i)).toBe("ready");
		expect(reasonOf(i, "ready", NOW)).toMatchObject({
			tag: "Likely:",
			text: expect.stringContaining("097fc82"),
		});
	});

	it("groups failed and stopped runs together, Retry first", () => {
		const stopped = incident({
			alerts: [alert({ status: "resolved", resolvedAt: at(1) })],
			investigations: [run({ status: "cancelled" })],
		});
		expect(needOf(stopped)).toBe("failed");
		expect(reasonOf(stopped, "failed", NOW).tag).toBe("Stopped by you");
		expect(actionsOf(stopped, "failed", "clear")).toMatchObject({
			primary: { label: "Retry run" },
			secondary: { label: "Resolve" },
		});
	});

	it("says an interrupted run was not resumed, and why (#981)", () => {
		const i = incident({
			investigations: [
				run({
					status: "failed",
					endReason: "interrupted",
					cut: { turnId: "turn-1", cause: "restart" },
					error: "Not resumed: Codex isn't signed in on studio-mac. Sign in there, then resume.",
				}),
			],
		});
		expect(needOf(i)).toBe("interrupted");
		const reason = reasonOf(i, "interrupted", NOW);
		expect(`${reason.tag} ${reason.text}`).toBe(
			"Interrupted, not resumed: Codex isn't signed in on studio-mac. Sign in there, then resume.",
		);
	});

	describe("one name and one action for an interrupted run (#1010)", () => {
		it("an interrupted run reads interrupted and resumes that same run by its id", () => {
			const cut = run({ status: "failed", endReason: "interrupted", cut: { turnId: "turn-1", cause: "restart" }, error: "PrismaLens restarted" });
			const i = incident({ investigations: [cut] });
			expect(needOf(i)).toBe("interrupted");
			expect(groupNeeds([i])[0]?.key).toBe("interrupted");
			expect(NEED_GROUPS.find((g) => g.key === "interrupted")?.label).toBe("Run interrupted");
			expect(reasonOf(i, "interrupted", NOW).tag).toBe("Interrupted:");
			expect(actionsOf(i, "interrupted", "steady")).toEqual({
				primary: { kind: "resume", label: "Resume", runId: cut.id },
			});
		});

		it("an interrupted run its agent's exit cut names the exit (#1334 L3)", () => {
			const cut = run({ status: "failed", endReason: "interrupted", cut: { turnId: "turn-1", cause: "agent_exit" }, error: null, completedAt: at(1) });
			const reason = reasonOf(incident({ investigations: [cut] }), "interrupted", NOW);
			expect(`${reason.tag} ${reason.text}`).toBe(`Interrupted: its agent exited at ${formatClock(at(1))}`);
		});

		it.each([
			["sign_in", "its agent's sign-in expired"],
			["sleep", "the computer went to sleep"],
			["reopen", "its agent could not reopen the conversation"],
		] as const)("an interrupted run a %s cut names that cause (#1334 L3)", (cause, when) => {
			const cut = run({
				status: "failed",
				endReason: "interrupted",
				cut: { turnId: "turn-1", cause: cause as never },
				error: null,
				completedAt: at(1),
			});
			const reason = reasonOf(incident({ investigations: [cut] }), "interrupted", NOW);
			expect(reason.tag).toBe("Interrupted:");
			expect(reason.text).toBe(`${when} at ${formatClock(at(1))}`);
		});

		it.each(["sign_in", "sleep", "reopen"] as const)(
			"an interrupted run a %s cut never reads PrismaLens restarted (#1334 L3)",
			(cause) => {
				const cut = run({
					status: "failed",
					endReason: "interrupted",
					cut: { turnId: "turn-1", cause: cause as never },
					error: null,
					completedAt: at(1),
				});
				const reason = reasonOf(incident({ investigations: [cut] }), "interrupted", NOW);
				expect(reason.text).not.toContain("PrismaLens restarted");
			},
		);

		it("a failed run keeps Retry run", () => {
			const i = incident({ investigations: [run({ status: "failed", error: "boom" })] });
			expect(needOf(i)).toBe("failed");
			expect(actionsOf(i, "failed", "steady").primary).toEqual({ kind: "investigate", label: "Retry run" });
		});

		it("a run you stopped keeps Stopped by you and Retry run", () => {
			const i = incident({ investigations: [run({ status: "cancelled", endReason: "operator" })] });
			expect(needOf(i)).toBe("failed");
			expect(reasonOf(i, "failed", NOW).tag).toBe("Stopped by you");
			expect(actionsOf(i, "failed", "steady").primary).toEqual({ kind: "investigate", label: "Retry run" });
		});

		it("a sign_in cut opens the thread instead of a bare Resume, keeping Resolve when firing is clear", () => {
			const cut = run({
				status: "failed",
				endReason: "interrupted",
				cut: { turnId: "turn-1", cause: "sign_in" },
				error:
					"Not resumed: Codex needs you to sign in again before it can reopen this thread's conversation.",
			});
			const i = incident({
				alerts: [alert({ status: "resolved", resolvedAt: at(1) })],
				investigations: [cut],
			});
			expect(actionsOf(i, "interrupted", "clear")).toEqual({
				primary: { kind: "open", label: "Open", runId: cut.id },
				secondary: { kind: "resolve", label: "Resolve" },
			});
		});

		it("an interrupted run cut by agent_exit keeps Resume as its primary action", () => {
			const cut = run({
				status: "failed",
				endReason: "interrupted",
				cut: { turnId: "turn-1", cause: "agent_exit" },
				error: null,
			});
			const i = incident({ investigations: [cut] });
			expect(actionsOf(i, "interrupted", "steady")).toEqual({
				primary: { kind: "resume", label: "Resume", runId: cut.id },
			});
		});
	});

	it("a plain chat's interrupted run reads interrupted and resumes that chat run", () => {
		const cut = run({
			kind: "chat",
			status: "failed",
			endReason: "interrupted",
					cut: { turnId: "turn-1", cause: "restart" },
			error: "PrismaLens restarted",
		});
		const chat = incident({
			tags: ["chat"],
			alertCount: 0,
			alerts: [],
			investigations: [cut],
		});
		expect(needOf(chat)).toBe("interrupted");
		expect(reasonOf(chat, "interrupted", NOW).tag).toBe("Interrupted:");
		expect(actionsOf(chat, "interrupted", "none").primary).toEqual({
			kind: "resume",
			label: "Resume",
			runId: cut.id,
		});
	});

	it("a plain chat that failed opens that chat run instead of retrying an investigation", () => {
		const failed = run({ kind: "chat", status: "failed", error: "model refused" });
		const chat = incident({
			tags: ["chat"],
			alertCount: 0,
			alerts: [],
			investigations: [failed],
		});
		expect(needOf(chat)).toBe("failed");
		expect(actionsOf(chat, "failed", "none").primary).toEqual({
			kind: "open",
			label: "Open",
			runId: failed.id,
		});
	});

	it("calls a never-run incident Not investigated with Investigate", () => {
		const i = incident({});
		expect(needOf(i)).toBe("uninvestigated");
		expect(reasonOf(i, "uninvestigated", NOW).text).toBe("Not investigated yet");
		expect(actionsOf(i, "uninvestigated", "steady").primary.label).toBe(
			"Investigate",
		);
	});

	it("offers Merge on a cleared incident that fired again", () => {
		const target = crypto.randomUUID();
		const i = incident({
			status: "resolved",
			resolvedAt: at(4),
			refiredAs: { id: target, number: 11, createdAt: at(1) },
		});
		expect(needOf(i)).toBe("cleared");
		expect(actionsOf(i, "cleared", "clear").primary).toEqual({
			kind: "merge",
			label: "Merge into INC-11",
			targetId: target,
		});
	});

	it("puts a run waiting on approval first", () => {
		const i = incident({
			investigations: [
				run({
					status: "running",
					completedAt: null,
					awaitingApprovalAt: at(0.1),
				}),
			],
		});
		const resolvedOne = incident({ status: "resolved" });
		expect(groupNeeds([resolvedOne, i]).map((g) => g.key)).toEqual([
			"approval",
			"cleared",
		]);
	});

	it("keeps resolved incidents out of the inbox", () => {
		expect(needOf(incident({ status: "closed" }))).toBeNull();
	});
});

describe("workingOf", () => {
	it("lists a working run with no finding, which no Needs you group holds", () => {
		const live = run({ status: "running", completedAt: null });
		const i = incident({ investigations: [live] });
		expect(groupNeeds([i])).toEqual([]);
		expect(workingOf([i])).toEqual([{ incident: i, run: live }]);
	});

	it("leaves out a follow-up on a finding, a run waiting on you, a chat and a resolved one", () => {
		const followUp = incident({
			investigations: [
				run({ status: "running", createdAt: at(0.1), completedAt: null }),
				run({ rootCause: "v1.42 sorts notes in Python" }),
			],
		});
		const approval = incident({
			investigations: [
				run({
					status: "running",
					completedAt: null,
					awaitingApprovalAt: at(0.1),
				}),
			],
		});
		const chat = incident({
			investigations: [
				run({ kind: "chat", status: "running", completedAt: null }),
			],
		});
		const closed = incident({
			status: "closed",
			investigations: [run({ status: "running", completedAt: null })],
		});
		expect(workingOf([followUp, approval, chat, closed])).toEqual([]);
	});

	it("is empty when nothing is working", () => {
		expect(workingOf([incident({})])).toEqual([]);
	});
});

describe("firingOf", () => {
	it("is worse only when more alerts fire than an hour ago", () => {
		const i = incident({
			alertCount: 2,
			alerts: [alert({ triggeredAt: at(5) }), alert({ triggeredAt: at(0.2) })],
		});
		expect(firingOf(i, NOW)).toBe("worse");
	});

	it("does not call a brand-new incident worse", () => {
		const i = incident({ alerts: [alert({ triggeredAt: at(0.1) })] });
		expect(firingOf(i, NOW)).toBe("steady");
	});

	it("tells cleared alerts and manual incidents apart", () => {
		expect(
			firingOf(
				incident({ alerts: [alert({ status: "resolved", resolvedAt: at(1) })] }),
				NOW,
			),
		).toBe("clear");
		expect(firingOf(incident({ alertCount: 0, alerts: [] }), NOW)).toBe("none");
	});

	it("counts an alert made through the alerts API as firing", () => {
		const i = incident({ alerts: [alert({ source: "api" })] });
		expect(firingOf(i, NOW)).toBe("steady");
	});

	it("leaves events out of the trend and the sparkline", () => {
		const i = incident({
			alertCount: 2,
			alerts: [
				alert({ source: "prometheus", triggeredAt: at(5) }),
				alert({ source: "webhook", triggeredAt: at(0.2) }),
			],
		});
		expect(firingOf(i, NOW)).toBe("steady");
		expect(firingSeries(i, NOW).at(-1)).toBe(1);
	});

	it("draws the last 24 hours, ending at now", () => {
		const series = firingSeries(
			incident({ alerts: [alert({ triggeredAt: at(3) })] }),
			NOW,
		);
		expect(series).toHaveLength(25);
		expect(series.at(-1)).toBe(1);
		expect(series[0]).toBe(0);
		expect(sparkPoints([0, 0]).split(" ")).toEqual(["0.0,22.0", "72.0,22.0"]);
	});
});

describe("rowStateOf: the sidebar row's one fact (#1020)", () => {
	it("is empty for a quiet incident with no run", () => {
		expect(rowStateOf(incident({}))).toBe(null);
	});
	it("shows a working run", () => {
		const live = run({ status: "running", completedAt: null });
		expect(rowStateOf(incident({ investigations: [live] }))).toBe("working");
	});
	it("shows a failed run over nothing", () => {
		const failed = run({ status: "failed" });
		expect(rowStateOf(incident({ investigations: [failed] }))).toBe("failed");
	});
	it("shows a finding ready", () => {
		const found = run({ rootCause: "Index dropped" });
		expect(rowStateOf(incident({ investigations: [found] }))).toBe("ready");
	});
	it("puts a working follow-up above the finding it checks", () => {
		const live = run({ status: "running", createdAt: at(0.1), completedAt: null });
		const found = run({ rootCause: "Index dropped" });
		expect(rowStateOf(incident({ investigations: [live, found] }))).toBe(
			"working",
		);
	});

});

describe("a provider stop is Limited or Blocked, never Failed (#1101)", () => {
	const reset = "2026-10-10T13:40:00.000Z";

	it("a limited run sits in Limited, reads its reset and opens its thread", () => {
		const stopped = run({
			status: "failed",
			endReason: "limited",
			limitResetsAt: reset,
			error: "Claude Code reached its session limit.",
		});
		const i = incident({ investigations: [stopped] });
		expect(needOf(i)).toBe("limited");
		expect(reasonOf(i, "limited", NOW)).toEqual({
			tag: "Limited:",
			tagTone: "warn",
			text: `resumes ${formatClock(reset)}`,
		});
		expect(actionsOf(i, "limited", "steady")).toEqual({
			primary: { kind: "open", label: "Open", runId: stopped.id },
		});
	});

	it("a blocked run sits in Blocked with the provider's cause", () => {
		const i = incident({
			investigations: [
				run({
					status: "failed",
					endReason: "blocked",
					error: "OpenCode is out of credit on its API account.",
				}),
			],
		});
		expect(needOf(i)).toBe("blocked");
		expect(reasonOf(i, "blocked", NOW).tag).toBe("Blocked:");
		expect(NEED_GROUPS.find((g) => g.key === "blocked")?.label).toBe(
			"Blocked",
		);
	});
});
