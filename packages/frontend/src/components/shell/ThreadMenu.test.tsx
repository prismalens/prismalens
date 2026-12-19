// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, SettlePreview } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	type MenuThread,
	settlePreviewLine,
	transcriptText,
} from "./ThreadMenu.js";

const makeThread = (over: Partial<MenuThread> = {}): MenuThread => ({
	id: "t-1",
	title: "Test Thread",
	status: "completed",
	scheduleId: null,
	repositoryId: "repo-1",
	settledAt: null,
	pinnedAt: null,
	archivedAt: null,
	...over,
});

describe("ThreadMenu helpers (#1101 category 20)", () => {
	// fd1fac924: settling never ends the threads it started, so the line counts none.
	// 3d891b694: a cron reads as a schedule, from the SETTLE_HOLDS words.
	it("settlePreviewLine({running:0,watches:2,crons:1,wakes:0,worktrees:[]}) === 'Ends 2 watches and 1 schedule'", () => {
		const preview: SettlePreview = {
			running: 0,
			watches: 2,
			crons: 1,
			wakes: 0,
			worktrees: [],
		};
		expect(settlePreviewLine(preview)).toBe("Ends 2 watches and 1 schedule");
	});

	it("transcriptText", () => {
		const base = {
			runId: "11111111-1111-4111-8111-111111111111",
			branchId: "main",
			path: [],
			ts: "2026-11-12T12:00:00.000Z",
		};
		const events: CanonicalEvent[] = [
			{
				...base,
				kind: "operator_message",
				text: "Hello agent",
				mode: "queue",
				delivered: true,
				seq: 1,
			},
			{
				...base,
				kind: "agent_step",
				text: "Hello operator! How can I help?",
				toolCalls: [],
				seq: 2,
			},
			{
				...base,
				kind: "error",
				message: "Internal error",
				seq: 3,
			},
			{
				...base,
				kind: "agent_step",
				text: "Here is the plan.",
				toolCalls: [],
				seq: 4,
			},
		];

		const text = transcriptText(events);
		expect(text).toBe(
			"You: Hello agent\n\nAgent: Hello operator! How can I help?\n\nAgent: Here is the plan.",
		);
	});
});
