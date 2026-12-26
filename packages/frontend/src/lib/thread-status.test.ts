// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadStatus, ThreadStatusInfo, WaitingOn } from "@prismalens/contracts";
import { beforeAll, describe, expect, it } from "vitest";
import { loadCronWords, needsYouNow, rowReason, statusReason, statusWithAsks, waitingLine } from "./thread-status.js";

// Cron words load on first use, off the first paint (#1101 category 12).
beforeAll(() => loadCronWords());

const fixedClock = (iso: string) => `fixed(${iso})`;

it.each<ThreadStatusInfo>([
	{ status: "done" },
	{ status: "stopped" },
	{ status: "failed", checks: { number: 1374 } },
	{ status: "interrupted" },
	{ status: "blocked", host: "disk_full" },
	{ status: "limited", mode: "usage_limit" },
])("keeps $status when a leftover permission or question arrives", (info) => {
	const openedAt = "2026-11-12T10:00:00.000Z";
	const later = "2026-11-12T10:00:01.000Z";
	expect(statusWithAsks("run", info, [], [{ askId: "ask", kind: "permission", openedAt }], undefined, later)).toEqual(info);
	expect(statusWithAsks("run", info, [], [{ askId: "ask", kind: "question", openedAt }], undefined, later)).toEqual(info);
});

it("waits on an ask that opened after the list last read its thread, whatever that read said", () => {
	const read = "2026-11-12T10:00:00.000Z";
	const ask = { askId: "ask", kind: "permission" as const, openedAt: "2026-11-12T10:00:05.000Z" };
	expect(statusWithAsks("run", { status: "done" }, [], [ask], undefined, read)).toEqual({ status: "approval" });
});

describe("statusWithAsks after this device answered an ask", () => {
	const answered = [{ threadId: "run", askId: "first" }];

	it("works again while the server still names the answered ask", () => {
		expect(statusWithAsks("run", { status: "approval" }, answered, [], "first")).toEqual({ status: "working" });
	});

	it("keeps asking when the server names a new ask the list has not brought yet", () => {
		expect(statusWithAsks("run", { status: "approval" }, answered, [], "second")).toEqual({ status: "approval" });
		expect(statusWithAsks("run", { status: "question" }, answered, [], "second")).toEqual({ status: "question" });
	});
});

describe("waitingLine (#1101 category 2)", () => {
	it("pr kind", () => {
		const wChecks: WaitingOn = {
			kind: "pr",
			number: 331,
			until: "checks_done",
		};
		expect(waitingLine(wChecks, fixedClock)).toBe("Watching PR #331 checks");

		const wReview: WaitingOn = {
			kind: "pr",
			number: 331,
			until: "review",
		};
		expect(waitingLine(wReview, fixedClock)).toBe("Watching PR #331 for review");

		const wMerged: WaitingOn = {
			kind: "pr",
			number: 331,
			until: "merged",
		};
		expect(waitingLine(wMerged, fixedClock)).toBe("Watching PR #331 until merged");

		const wNoNum: WaitingOn = {
			kind: "pr",
			number: null,
			until: "checks_done",
		};
		expect(waitingLine(wNoNum, fixedClock)).toBe("Watching a PR checks");
	});

	it("cron kind", () => {
		const wCronWithNext: WaitingOn = {
			kind: "cron",
			schedule: "*/30 * * * *",
			nextAt: "2026-11-12T14:10:00.000Z",
		};
		expect(waitingLine(wCronWithNext, fixedClock)).toBe(
			"Every 30 minutes, next fixed(2026-11-12T14:10:00.000Z)",
		);

		const wCronNoNext: WaitingOn = {
			kind: "cron",
			schedule: "*/30 * * * *",
			nextAt: null,
		};
		expect(waitingLine(wCronNoNext, fixedClock)).toBe("Every 30 minutes");
	});

	// b03f1e07d: a wake reads "Wakes <time>", so a relative time reads "Wakes in 2h".
	it("wake kind", () => {
		const wWake: WaitingOn = {
			kind: "wake",
			at: "2026-11-12T15:40:00.000Z",
		};
		expect(waitingLine(wWake, fixedClock)).toBe(
			"Wakes fixed(2026-11-12T15:40:00.000Z)",
		);
	});
});

describe("statusReason (#1101 category 2)", () => {
	it("statusReason for working quiet ('Working, quiet for 12 min')", () => {
		const now = Date.parse("2026-11-12T12:00:00.000Z");
		const quietSince = new Date(now - 12 * 60_000).toISOString();
		const thread = {} as ThreadRow;
		const reason = statusReason(
			thread,
			{ status: "working", quietSince },
			now,
			fixedClock,
		);
		expect(reason).toBe("Working, quiet for 12 min");
	});

	it("a row failed by its PR's checks names the PR, over the run's own error (#1193)", () => {
		const reason = (number: number | null) =>
			statusReason({ error: "harness exceeded its wall clock (1800 s)" } as ThreadRow, { status: "failed", checks: { number } }, 0, fixedClock);
		expect([reason(77), reason(null)]).toEqual(["Checks failing on PR #77", "Checks failing on its PR"]);
	});

	it("words a failed row's raw error, never quoting it", () => {
		const reason = (error: string | null) =>
			statusReason({ error } as ThreadRow, { status: "failed" }, 0, fixedClock);
		expect(reason("harness exceeded its wall clock (1800 s)")).toBe(
			"The run hit its time limit",
		);
		expect(reason("investigation produced no evidence: no tool ran")).toBe(
			"The agent finished without running a single check, so there is no report",
		);
		expect(
			reason("report did not validate after two retries (no-json-block: none)"),
		).toBe("The agent's report could not be read");
		expect(
			reason('harness exited early (code=1): API Error: 401 {"type":"error"}'),
		).toBe("The agent's API key was rejected");
		expect(reason(null)).toBe("Run failed");
	});

	it.each([
		[
			"Unsupported ACP protocol version 2; expected 1",
			"Claude Code version is incompatible",
		],
		[
			"Unsupported ACP protocol version 0; expected 1",
			"Claude Code version is incompatible",
		],
		["harness exceeded its wall clock (1800 s)", "The run hit its time limit"],
	])("a failed Claude Code row with '%s' reads '%s'", (error, words) => {
		const thread = { harness: "claude-code", error } as ThreadRow;
		expect(statusReason(thread, { status: "failed" }, 0, fixedClock)).toBe(
			words,
		);
	});
});


describe("an interrupted row names what cut its turn (#1334 L3)", () => {
	it.each([
		["restart", "PrismaLens restarted mid-run"],
		["agent_exit", "The agent exited mid-run"],
		["sign_in", "Sign in again to resume"],
		["sleep", "The computer went to sleep mid-run"],
		["reopen", "Conversation didn't reopen"],
	] as const)("%s reads as its sentence", (cause, words) => {
		const info: ThreadStatusInfo = { status: "interrupted", turnId: "turn-1", cause: cause as never };
		expect(statusReason({} as ThreadRow, info, 0, fixedClock)).toBe(words);
		expect(rowReason({} as ThreadRow, info, 0, fixedClock)).toEqual({ words });
	});
});

describe("needsYouNow", () => {
	const now = Date.parse("2026-11-12T12:00:00.000Z");
	const needs = (status: ThreadStatus, over: Partial<ThreadRow> = {}) =>
		needsYouNow(
			{ section: "active", unseen: false, lastActivityAt: "2026-11-11T12:00:00.000Z", ...over } as ThreadRow,
			{ status },
			now,
		);

	it("holds a failure that was read for a day, and one never read for longer", () => {
		expect(needs("failed", { lastActivityAt: "2026-11-11T12:00:00.001Z" })).toBe(true);
		expect(needs("failed")).toBe(false);
		expect(needs("failed", { unseen: true })).toBe(true);
	});

	it("drops a settled thread's stop or failure, and never its ask", () => {
		const settled = { section: "settled", unseen: true } as const;
		expect(needs("failed", settled)).toBe(false);
		expect(needs("blocked", settled)).toBe(false);
		expect(needs("question", settled)).toBe(true);
	});
});
