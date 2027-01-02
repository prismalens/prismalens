// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import { COMMAND_LEAD } from "./prompt.js";
import {
	claimsNext,
	messagePrompts,
	onlyCompacts,
	runOpening,
	settledRows,
} from "./run-plan.js";
import type { TurnEnd } from "./turn-steps.js";

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

const done: TurnEnd = { stop: "end_turn" };
const failed: TurnEnd = { error: "the agent exited" };

describe("a run that compacts first", () => {
	it("is only the compaction when that was asked for alone", () => {
		expect(onlyCompacts(done, true)).toBe(true);
	});

	it("is only the compaction when it failed, with a message still to say", () => {
		expect(onlyCompacts(failed, false)).toBe(true);
	});

	it("goes on to its message when the compaction worked", () => {
		expect(onlyCompacts(done, false)).toBe(false);
	});

	it("is not a compaction when it did not compact", () => {
		expect(onlyCompacts(null, true)).toBe(false);
	});
});

describe("what a run says first", () => {
	const from = (over: Partial<Parameters<typeof runOpening>[0]> = {}) =>
		runOpening({
			resumes: false,
			opensFromQueue: false,
			onlyCompacts: false,
			queued: false,
			...over,
		});

	it("is the thread's first message on a new thread", () => {
		expect(from()).toBe("first");
	});

	it("is a follow-up on a thread that ran before", () => {
		expect(from({ resumes: true })).toBe("follow_up");
	});

	it("is a follow-up when the run opens from the queue and a message was claimed", () => {
		expect(from({ resumes: true, opensFromQueue: true, queued: true })).toBe(
			"follow_up",
		);
	});

	it("is nothing when the queue's message was taken back before the run asked", () => {
		expect(from({ resumes: true, opensFromQueue: true })).toBe("nothing");
	});

	it("is the compaction alone, even with a message waiting", () => {
		expect(
			from({
				resumes: true,
				opensFromQueue: true,
				queued: true,
				onlyCompacts: true,
			}),
		).toBe("compacted");
	});
});

describe("the next message in line", () => {
	it("is claimed after a turn the agent ended", () => {
		expect(claimsNext(done, false, "follow_up")).toBe(true);
	});

	it("is left in line after a turn that failed", () => {
		expect(claimsNext(failed, false, "follow_up")).toBe(false);
	});

	it("is left in line once the run was stopped", () => {
		expect(claimsNext(done, true, "follow_up")).toBe(false);
	});

	it("is not asked for again by a run whose opening claim found nothing", () => {
		expect(claimsNext(done, false, "nothing")).toBe(false);
	});
});

describe("the prompts a message takes", () => {
	const prompts = (over: Partial<Parameters<typeof messagePrompts>[0]> = {}) =>
		messagePrompts({
			command: null,
			body: "fix the build",
			before: [],
			after: [],
			framed: false,
			files: false,
			instructionsOwed: false,
			...over,
		});

	it("is one prompt, with what PrismaLens adds around the words", () => {
		expect(prompts({ before: ["earlier"], after: ["later"] })).toEqual({
			as: "message",
			text: "earlier\n\nfix the build\n\nlater",
		});
	});

	it("is the command alone when nothing goes with it", () => {
		expect(prompts({ command: "/review", body: "/review" })).toEqual({
			as: "command",
			lead: null,
			command: "/review",
		});
	});

	it("puts what goes with a command in a lead prompt before it", () => {
		expect(
			prompts({
				command: "/review",
				body: "/review\n\nquoted",
				addendum: "quoted",
				before: ["earlier"],
				after: ["later"],
			}),
		).toEqual({
			as: "command",
			lead: `earlier\n\n${COMMAND_LEAD}\n\nquoted\n\nlater`,
			command: "/review",
		});
	});

	it.each([
		["files", { files: true }],
		["a frame", { framed: true }],
		["the shared instructions still owed", { instructionsOwed: true }],
	])("leads a command that comes with %s", (_what, over) => {
		expect(prompts({ command: "/review", body: "/review", ...over })).toEqual({
			as: "command",
			lead: COMMAND_LEAD,
			command: "/review",
		});
	});
});

describe("the rows of the messages a prompt carried", () => {
	const row = (text: string, messageId?: string) => ({
		kind: "operator_message" as const,
		runId: "33333333-3333-4333-8333-333333333333",
		branchId: "main",
		path: [],
		seq: 1,
		ts: "2026-01-01T00:00:00.000Z",
		text,
		mode: "queue" as const,
		delivered: false,
		...(messageId ? { messageId } : {}),
	});

	it("are all written as delivered once the prompt went out", () => {
		expect(
			settledRows([row("one", FIRST), row("two", SECOND)], true, FIRST),
		).toEqual([
			{ ...row("one", FIRST), delivered: true },
			{ ...row("two", SECOND), delivered: true },
		]);
	});

	it("leave out the message the queue has again when the prompt never went", () => {
		expect(
			settledRows([row("one", FIRST), row("two", SECOND)], false, FIRST),
		).toEqual([{ ...row("two", SECOND), delivered: false }]);
	});

	it("keep a row with no queued message when the prompt never went", () => {
		expect(settledRows([row("note")], false, null)).toEqual([
			{ ...row("note"), delivered: false },
		]);
	});
});
