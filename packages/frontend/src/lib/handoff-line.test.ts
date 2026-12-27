// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { formatClock } from "./format-time";
import { handedOff, handoffRecord } from "./handoff-line";

describe("handoff-line helpers", () => {
	it("handoff-L2 handoffRecord with model and from, and without both", () => {
		const at = "2026-10-21T14:32:00Z";
		const names = {
			agent: (id: string) => (id === "claude" ? "Claude" : id === "codex" ? "Codex" : id),
			model: (id: string) => (id === "gpt-4" ? "GPT-4" : id),
		};

		const viaFull = {
			harness: "codex",
			model: "gpt-4",
			accessLevel: "auto" as const,
			handoff: {
				from: "claude",
				carried: "the brief and report",
				omitted: null,
			},
		};
		const expectedFull = `Codex, GPT-4, took over from Claude at ${formatClock(at)}, in a fresh session. It got the brief and report.`;
		expect(handoffRecord(viaFull, at, names)).toBe(expectedFull);

		const viaMinimal = {
			harness: "codex",
			model: null,
			accessLevel: null,
			handoff: {
				carried: "the brief and report",
				omitted: null,
			},
		};
		const expectedMinimal = `Codex, took over at ${formatClock(at)}, in a fresh session. It got the brief and report.`;
		expect(handoffRecord(viaMinimal, at, names)).toBe(expectedMinimal);
	});

	it("handoff-L2 handedOff helper verifies via.handoff in operator_message", () => {
		const baseEvent = {
			runId: "run-1",
			branchId: "run",
			path: [],
			seq: 0,
			ts: "2026-10-21T10:00:00Z",
		};

		const eventsWithoutHandoff: CanonicalEvent[] = [
			{
				kind: "error",
				...baseEvent,
				message: "something went wrong",
			},
			{
				kind: "operator_message",
				...baseEvent,
				seq: 1,
				text: "resume",
				mode: "queue",
				delivered: true,
			},
		];
		expect(handedOff(eventsWithoutHandoff)).toBe(false);

		const eventsWithHandoff: CanonicalEvent[] = [
			...eventsWithoutHandoff,
			{
				kind: "operator_message",
				...baseEvent,
				seq: 2,
				text: "continue",
				mode: "queue",
				delivered: true,
				via: {
					harness: "codex",
					model: null,
					accessLevel: null,
					handoff: {
						carried: "alert",
						omitted: null,
					},
				},
			},
		];
		expect(handedOff(eventsWithHandoff)).toBe(true);
	});
});
