// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { formatClock } from "./format-time";
import { endHint, isStopMessage, messageEndLine } from "./run-end-line";

describe("end-line sentences (#673 w59, DESIGN §3)", () => {
	it("a stopped reportless investigation offers both verbs when its session reopens", () => {
		expect(endHint({ kind: "report", status: "cancelled", continuable: true })).toBe(
			"Continue to finish the report, or ask about what it found.",
		);
		expect(endHint({ kind: "report", status: "cancelled", continuable: false })).toBeNull();
	});

	it("a failed reportless investigation: try again when continuable, else a new run", () => {
		expect(endHint({ kind: "report", status: "failed", continuable: true })).toBe(
			"Retry the run, or ask about the failure.",
		);
		expect(endHint({ kind: "report", status: "failed" })).toBe("Start a new run.");
	});

	it("a chat adds nothing", () => {
		expect(endHint({ kind: "chat", status: "cancelled", continuable: false })).toBeNull();
		expect(endHint({ kind: "chat", status: "failed" })).toBeNull();
	});

	it("a follow-up's own end: a stop at its time, else the agent's sentence", () => {
		expect(isStopMessage("investigation cancelled")).toBe(true);
		expect(messageEndLine("investigation cancelled", "2026-10-08T17:40:00Z")).toMatch(/^Stopped by you at \d{1,2}:\d{2}/);
		expect(messageEndLine("the agent crashed.", null)).toBe("The agent stopped: the agent crashed. Reply to try again.");
	});
});

describe("a stop before or without a run's follow-up", () => {
	const at = "2026-10-08T17:40:00Z";
	const app = { by: "app", id: "app-1", name: "Claude Code" } as const;

	it.each([
		"Stopped before the follow-up started.",
		"Stopped; no run held the follow-up.",
	])("reads %s as a stop, by the user or by an app", (message) => {
		expect(isStopMessage(message)).toBe(true);
		expect(messageEndLine(message, at)).toBe(
			`Stopped by you at ${formatClock(at)}`,
		);
		expect(messageEndLine(message, at, undefined, undefined, app)).toBe(
			`Stopped by Claude Code at ${formatClock(at)}`,
		);
	});

	it("never names an author on a real failure", () => {
		expect(isStopMessage("the agent crashed.")).toBe(false);
		expect(
			messageEndLine("the agent crashed.", at, undefined, undefined, app),
		).toBe("The agent stopped: the agent crashed. Reply to try again.");
	});
});
