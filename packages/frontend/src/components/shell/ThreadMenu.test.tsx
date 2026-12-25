// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, SettlePreview } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import {
	disabledWhy,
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

const TS0 = "2026-11-12T12:00:00.000Z";

describe("ThreadMenu helpers (#1101 category 20)", () => {
	it("disabledWhy for archive on a running thread ('Stop the run first')", () => {
		const runningThread = makeThread({ status: "running" });
		expect(disabledWhy(runningThread, "archive")).toBe("Stop the run first");
	});

	// cp6 follow-up (#1101): a schedule's thread takes a reply, so it forks like any other.
	it("disabledWhy for fork on a schedule's thread is null", () => {
		expect(disabledWhy(makeThread({ scheduleId: "s1" }), "fork")).toBe(null);
	});

	// fd1fac924: settling never ends the threads it started, so the line counts none.
	// 3d891b694: a cron reads as a schedule, from the SETTLE_HOLDS words.
	it("settlePreviewLine({running:0,watches:2,crons:1,wakes:0,worktrees:[]}) === 'Ends 2 pull request watches and 1 schedule'", () => {
		const preview: SettlePreview = {
			running: 0,
			watches: 2,
			crons: 1,
			commands: 0,
			wakes: 0,
			worktrees: [],
		};
		expect(settlePreviewLine(preview)).toBe(
			"Ends 2 pull request watches and 1 schedule",
		);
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

	it("transcriptText names each part of a batch by its own sender", () => {
		const text = transcriptText([
			{
				runId: "11111111-1111-4111-8111-111111111111",
				branchId: "main",
				path: [],
				ts: "2026-11-12T12:00:00.000Z",
				kind: "operator_message",
				text: "Carry on\n\nnightly run\n\nmy draft",
				origin: { kind: "system" },
				parts: [
					{ origin: { kind: "system" }, text: "Carry on" },
					{
						origin: { kind: "schedule", name: "nightly" },
						text: "nightly run",
					},
					{ origin: { kind: "person" }, text: "my draft" },
				],
				mode: "queue",
				delivered: true,
				seq: 1,
			},
		]);
		expect(text).toBe(
			"PrismaLens: Carry on\n\nnightly: nightly run\n\nYou: my draft",
		);
	});

	it("transcriptText copies a report without the line that points its agent at the whole thread", () => {
		const text = transcriptText([
			{
				runId: "11111111-1111-4111-8111-111111111111",
				branchId: "main",
				path: [],
				ts: "2026-11-12T12:00:00.000Z",
				kind: "operator_message",
				text: "Tests pass.\n\nRead the whole thread with pl_thread_read: /threads/5d3191fd-dbcc-4adc-9503-2166d9a11f69",
				origin: { kind: "child", name: "Check the pool" },
				mode: "queue",
				delivered: true,
				seq: 1,
			},
		]);
		expect(text).toBe("Check the pool: Tests pass.");
	});

	it("transcriptText keeps each sender of a batch replayed after a restart", () => {
		const restart = {
			stoppedAt: TS0,
			resumedAt: TS0,
			by: "auto" as const,
			cause: "provider" as const,
		};
		const event = (seq: number, text: string, extra: object) => ({
			runId: "11111111-1111-4111-8111-111111111111",
			branchId: "main",
			path: [],
			ts: TS0,
			kind: "operator_message" as const,
			text,
			mode: "queue" as const,
			delivered: true,
			seq,
			via: { harness: "claude-code", model: null, accessLevel: null, restart },
			...extra,
		});
		const text = transcriptText([
			event(1, "nightly run\n\nmy draft", {
				origin: { kind: "system" },
				parts: [
					{
						origin: { kind: "schedule", name: "nightly" },
						text: "nightly run",
					},
					{ origin: { kind: "person" }, text: "my draft" },
				],
			}),
			event(2, "PrismaLens restarted", {}),
		]);
		expect(text).toBe(
			"nightly: nightly run\n\nYou: my draft\n\nPrismaLens: PrismaLens restarted",
		);
	});
});
