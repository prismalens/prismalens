// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type CanonicalEvent, turnDid, workOf } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { deriveSteps } from "@/components/run/run-steps";
import { didOf, listed, sayDid, turnWords } from "./transcript-work";

type Call = [name: string, args: Record<string, unknown>, ok?: boolean];

/** A turn's record: each call, then its result. */
function events(calls: Call[]): CanonicalEvent[] {
	return calls.flatMap(([name, args, ok = true], i) => {
		const base = {
			runId: "run-1",
			branchId: "main",
			path: [],
			ts: new Date(1700000000000 + i * 1000).toISOString(),
		};
		const toolCallId = `call-${i}`;
		return [
			{
				...base,
				seq: i * 2 + 1,
				kind: "agent_step",
				label: "agent",
				text: "",
				toolCalls: [{ toolCallId, name, args }],
			},
			{
				...base,
				seq: i * 2 + 2,
				kind: "tool_result",
				label: null,
				result: {
					toolCallId,
					name,
					ok,
					source: name,
					preview: "done",
				},
			},
		] as CanonicalEvent[];
	});
}

const served = (calls: Call[]) => {
	const work = events(calls).map(workOf);
	return turnDid(
		work.flatMap((w) => w.calls),
		new Map(work.flatMap((w) => (w.end ? [[w.end.id, w.end]] : []))),
	);
};
const paged = (calls: Call[]) => didOf(deriveSteps(events(calls)));
const said = (calls: Call[]) => sayDid(paged(calls));

const edit = (path: string, ok = true): Call => ["edit", { path }, ok];
const run: Call = ["bash", { command: "make check" }];
const read = (path: string): Call => ["read_file", { path }];

describe("a turn's work in words", () => {
	it.each([
		["two edited files and three commands", [edit("a.ts"), edit("b.ts"), run, run, run], "edited a.ts and b.ts, ran 3 commands"],
		["three edited files", [edit("a.ts"), edit("b.ts"), edit("c.ts")], "edited a.ts, b.ts and 1 more"],
		["one file edited twice", [edit("a.ts"), edit("a.ts")], "edited a.ts"],
		["a failed edit beside a failed command", [edit("a.ts", false), ["bash", { command: "make" }, false]], "ran 1 command"],
		["one command with a description", [["bash", { command: "make", description: "Check the build" }]], "Check the build"],
		["one read", [read("src/queue.ts")], "read queue.ts"],
		["commands and reads", [run, run, read("a.ts")], "ran 2 commands, read 1 file"],
		["more than two kinds, the changed things first", [read("r.ts"), run, edit("a.ts")], "edited a.ts, ran 1 command"],
	] as [string, Call[], string][])("says %s", (_case, calls, words) => {
		expect(said(calls)).toBe(words);
	});

	it("says one sub-agent start by its description and two by their count", () => {
		expect(sayDid(didOf([], ["map the routes"]))).toBe(
			"started sub-agent: map the routes",
		);
		expect(sayDid(didOf([], ["map the routes", "read the logs"]))).toBe(
			"started 2 sub-agents",
		);
	});

	it("puts the time before the work, the time alone without work, and marks an earlier part", () => {
		const did = paged([edit("a.ts"), run, run]);
		expect(turnWords({ seconds: 180, did })).toEqual({
			work: "Worked for 3m 00s · edited a.ts, ran 2 commands",
			pl: null,
		});
		expect(turnWords({ seconds: 12, did: null })).toEqual({
			work: "Worked for 12s",
			pl: null,
		});
		expect(turnWords({ seconds: 180, did, earlier: true })).toEqual({
			work: "Earlier: edited a.ts, ran 2 commands",
			pl: null,
		});
	});

	it("counts the same record the same for the server and the page", () => {
		const calls = [
			edit("src/a.ts"),
			edit("src/b.ts", false),
			run,
			["bash", { command: "make" }, false] as Call,
			read("c.ts"),
		];
		const expected = {
			edited: 1,
			agents: 0,
			ran: 2,
			read: 1,
			searched: 0,
			used: 0,
			names: ["a.ts"],
		};
		expect(served(calls)).toEqual(expected);
		expect(paged(calls)).toEqual(expected);
	});
});

it("says two of 300 edited files by name and counts the rest", () => {
	const calls = Array.from({ length: 300 }, (_, i) =>
		edit(`src/pkg${i}/${i % 2 ? "b" : "a"}.ts`),
	);
	expect(said(calls)).toBe("edited a.ts, b.ts and 298 more");
});

it.each([
	["all of three", ["a", "b", "c"], 3, "a, b and c"],
	["two of eight", ["a", "b", "c", "d", "e", "f", "g", "h"], 8, "a, b and 6 more"],
	["two names of 14", ["a", "b"], 14, "a, b and 12 more"],
])("lists %s", (_case, names, n, words) => {
	expect(listed(names, n)).toBe(words);
});
