// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadBatchCount } from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { type DeletedSchedules, deleteLines, whyNone } from "./thread-batch-words";

const count = (over: Partial<ThreadBatchCount> = {}): ThreadBatchCount => ({
	batchId: "11111111-1111-4111-8111-111111111111",
	action: "delete",
	threads: 1,
	sideQuestions: 0,
	waiting: 0,
	editing: 0,
	running: 0,
	runningThreads: [],
	subagents: 0,
	worktrees: [],
	...over,
});
const none: DeletedSchedules = { agents: 0, people: 0 };
const named = (title: string | null, n: number) => ({ id: `t-${n}`, title });
const folder = (name: string) => ({
	dir: `/home/dev/.prismalens/worktrees/${name}`,
	reason: "unsaved work",
});

describe("what a delete says it takes", () => {
	it.each<[string, Partial<ThreadBatchCount>, DeletedSchedules, string[]]>([
		["nothing", {}, none, []],
		["1 sub-agent", { subagents: 1 }, none, ["Also deletes its 1 sub-agent"]],
		["2 sub-agents", { subagents: 2 }, none, ["Also deletes its 2 sub-agents"]],
		[
			"1 side question",
			{ sideQuestions: 1 },
			none,
			["Also deletes its 1 side question"],
		],
		[
			"2 side questions",
			{ sideQuestions: 2 },
			none,
			["Also deletes its 2 side questions"],
		],
		[
			"both",
			{ subagents: 2, sideQuestions: 1 },
			none,
			["Also deletes its 2 sub-agents and 1 side question"],
		],
		[
			"1 agent schedule",
			{},
			{ agents: 1, people: 0 },
			["Also deletes 1 schedule its agent made"],
		],
		[
			"2 agent schedules",
			{},
			{ agents: 2, people: 0 },
			["Also deletes 2 schedules its agent made"],
		],
		[
			"1 person's schedule",
			{},
			{ agents: 0, people: 1 },
			["1 schedule you made stays, without a thread"],
		],
		[
			"2 person's schedules",
			{},
			{ agents: 0, people: 2 },
			["2 schedules you made stay, without a thread"],
		],
		[
			"1 running",
			{ running: 1, runningThreads: [named("Fix login", 1)] },
			none,
			["Stops 1 thread still running: Fix login"],
		],
		[
			"2 running",
			{ running: 2, runningThreads: [named("Fix login", 1), named(null, 2)] },
			none,
			["Stops 2 threads still running: Fix login, Untitled"],
		],
		[
			"1 waiting message",
			{ waiting: 1 },
			none,
			["1 message is still waiting and will be deleted"],
		],
		[
			"2 waiting messages",
			{ waiting: 2 },
			none,
			["2 messages are still waiting and will be deleted"],
		],
		["1 edit", { editing: 1 }, none, ["1 unfinished edit will be lost"]],
		["2 edits", { editing: 2 }, none, ["2 unfinished edits will be lost"]],
		[
			"1 folder",
			{ worktrees: [folder("pl-one")] },
			none,
			["Leaves 1 folder with unsaved work on disk: pl-one"],
		],
		[
			"2 folders",
			{ worktrees: [folder("pl-one"), folder("pl-two")] },
			none,
			["Leaves 2 folders with unsaved work on disk: pl-one, pl-two"],
		],
	])("says %s", (_, over, schedules, lines) => {
		expect(deleteLines(count(over), schedules)).toEqual(lines);
	});

	it("puts what stays after what goes", () => {
		expect(
			deleteLines(
				count({ sideQuestions: 1, waiting: 1, worktrees: [folder("pl-one")] }),
				{ agents: 1, people: 1 },
			),
		).toEqual([
			"Also deletes its 1 side question",
			"Also deletes 1 schedule its agent made",
			"1 message is still waiting and will be deleted",
			"Leaves 1 folder with unsaved work on disk: pl-one",
			"1 schedule you made stays, without a thread",
		]);
	});

	it("gives the server's reason, or says nothing changed", () => {
		const result = {
			batchId: "11111111-1111-4111-8111-111111111111",
			action: "delete" as const,
			done: 0,
			undoUntil: null,
		};
		expect([
			whyNone({
				...result,
				outcomes: [
					{
						id: "t-1",
						title: null,
						outcome: "skipped",
						reason: "It was already deleted.",
					},
				],
			}),
			whyNone({ ...result, outcomes: [] }),
		]).toEqual(["It was already deleted.", "Nothing was changed."]);
	});
});
