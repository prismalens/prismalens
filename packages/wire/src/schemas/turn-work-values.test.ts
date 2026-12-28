// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { FoldedTurnSchema } from "./thread-window.js";
import { type CallEnd, type CallWork,
	callWork,
	DID_NAME_CHARS,
	DID_NAMES,
	turnDid, workOf } from "./turn-work-values.js";

const call = (id: string, name: string, args: Record<string, unknown>) =>
	callWork({ toolCallId: id, name, args }) as CallWork;
const edit = (id: string, path: string) => call(id, "edit", { path });
const run = (id: string) => call(id, "bash", { command: "make check" });
const end = (id: string, ok: boolean, seq = Number(id)): [string, CallEnd] => [
	id,
	{ id, ok, category: null, seq },
];
const none = { edited: 0, agents: 0, ran: 0, read: 0, searched: 0, used: 0 };

describe("turnDid: a turn's calls counted by what they did", () => {
	it("counts two edited files by name beside three commands", () => {
		const calls = [
			edit("1", "src/a.ts"),
			edit("2", "src/b.ts"),
			run("3"),
			run("4"),
			run("5"),
		];
		expect(turnDid(calls, new Map())).toEqual({
			...none,
			edited: 2,
			ran: 3,
			names: ["a.ts", "b.ts"],
		});
	});

	it("counts three edited files and names the first two", () => {
		const calls = [edit("1", "a.ts"), edit("2", "b.ts"), edit("3", "c.ts")];
		expect(turnDid(calls, new Map())).toEqual({
			...none,
			edited: 3,
			names: ["a.ts", "b.ts"],
		});
	});

	it("counts a file edited twice once", () => {
		expect(
			turnDid([edit("1", "a.ts"), edit("2", "a.ts")], new Map()),
		).toEqual({ ...none, edited: 1, names: ["a.ts"] });
	});

	it("counts nothing for a failed edit and still counts a failed command", () => {
		const calls = [edit("1", "a.ts"), run("2")];
		expect(turnDid(calls, new Map([end("1", false), end("2", false)]))).toEqual(
			{ ...none, ran: 1 },
		);
		expect(turnDid([edit("1", "a.ts")], new Map([end("1", false)]))).toBeNull();
	});
});

describe("callWork: what one call did", () => {
	it("takes a command's description as its words", () => {
		expect(
			callWork({
				toolCallId: "1",
				name: "bash",
				args: { command: "make check", description: " Check the build " },
			}),
		).toMatchObject({ did: "ran", label: "Check the build", path: null });
	});

	it("names a read by its file and a sub-agent start by its description", () => {
		expect(call("1", "read_file", { path: "src/queue.ts" })).toMatchObject({
			did: "read",
			label: "queue.ts",
		});
		expect(call("2", "Task", { description: "map the routes" })).toMatchObject({
			did: "agents",
			label: "map the routes",
		});
	});
});

describe("the names a turn's row carries", () => {
	const folded = (names: string[]) =>
		FoldedTurnSchema.safeParse({
			turnKey: "main:1",
			steps: 1,
			failed: 0,
			seconds: 1,
			hidden: 1,
			did: { ...none, edited: names.length, names },
		}).success;

	it("counts 300 edited files sharing names across folders and names two by file name", () => {
		const calls = Array.from({ length: 300 }, (_, i) =>
			edit(
				`${i}`,
				i % 2 ? `src\\pkg${i}\\b.ts` : `src/pkg${i}/a.ts`,
			),
		);
		const did = turnDid(calls, new Map());
		expect(DID_NAMES).toBe(2);
		expect(did).toEqual({ ...none, edited: 300, names: ["a.ts", "b.ts"] });
	});

	it("cuts a 200-character file name to the limit with an ellipsis", () => {
		expect(DID_NAME_CHARS).toBe(80);
		expect(turnDid([edit("1", `src/${"n".repeat(200)}`)], new Map())).toEqual({
			...none,
			edited: 1,
			names: [`${"n".repeat(79)}\u2026`],
		});
	});

	it.each(["Check src/queue.ts", "Check src\\queue.ts"])("gives a lone call no name when its description holds a path: %s", (description) => {
		expect(
			turnDid(
				[call("1", "bash", { command: "make", description })],
				new Map(),
			),
		).toStrictEqual({ ...none, ran: 1 });
	});

	it("is refused by the window schema with three names or an 81-character one", () => {
		expect(folded(["a.ts", "b.ts"])).toBe(true);
		expect(folded(["n".repeat(80)])).toBe(true);
		expect(folded(["a.ts", "b.ts", "c.ts"])).toBe(false);
		expect(folded(["n".repeat(81)])).toBe(false);
	});
});

describe("a failed call a later try made good", () => {
	const fixed = (calls: CallWork[], ends: [string, CallEnd][]) =>
		turnDid(calls, new Map(ends))?.fixed;
	const change = (id: string, old_string: string, new_string: string) =>
		call(id, "edit", { path: "a.ts", old_string, new_string });
	const long = "x".repeat(300);

	it.each([
		["the same command", run("1"), run("2"), 1],
		[
			"another command of the same length and opening",
			call("1", "bash", { command: `${long} --a` }),
			call("2", "bash", { command: `${long} --b` }),
			undefined,
		],
		["the same change, its place found", change("1", "on", "two"), change("2", "one", "two"), 1],
		["another change to the same file", change("1", "one", "two"), change("2", "five", "six"), undefined],
		[
			"a write of other content",
			call("1", "write", { path: "a.ts", content: "one" }),
			call("2", "write", { path: "a.ts", content: "two" }),
			undefined,
		],
		[
			"the same file read from another line",
			call("1", "read_file", { path: "a.ts", offset: 900 }),
			call("2", "read_file", { path: "a.ts" }),
			1,
		],
	] as [string, CallWork, CallWork, number | undefined][])(
		"counts a failure followed by %s as fixed: %#",
		(_case, first, second, n) => {
			expect(
				fixed([first, second], [end("1", false), end("2", true)]),
			).toBe(n);
		},
	);

	it("goes by when each call finished, not when it started", () => {
		const calls = [run("1"), run("2")];
		expect(fixed(calls, [end("2", true, 5), end("1", false, 6)])).toBeUndefined();
		expect(fixed(calls, [end("2", false, 5), end("1", true, 6)])).toBe(1);
	});
});

describe("a refused call never ran", () => {
	it("is left out of the count", () => {
		const calls = [run("1"), edit("2", "a.ts")];
		expect(turnDid(calls, new Map(), new Set(["2"]))).toEqual({
			...none,
			ran: 1,
		});
		expect(turnDid(calls, new Map(), new Set(["1", "2"]))).toBeNull();
	});

	it.each(["denied", "timed_out"] as const)(
		"is named by the ask a %s answer closes",
		(outcome) => {
			const base = { runId: "r", branchId: "main", path: [], seq: 1, ts: "" };
			expect(
				workOf({
					...base,
					kind: "permission_ask",
					askId: "ask-1",
					title: "Run make",
					detail: "make",
					toolKind: "execute",
					toolCallId: "1",
				}),
			).toEqual({ calls: [], asks: { askId: "ask-1", callId: "1" } });
			expect(
				workOf({ ...base, kind: "permission_answer", askId: "ask-1", outcome }),
			).toEqual({ calls: [], refused: "ask-1" });
		},
	);
});

describe("approved commands, which have a line of their own", () => {
	it("are not counted when every command was approved, and the rest of the turn is", () => {
		const calls = [run("1"), run("2"), edit("3", "a.ts")];
		expect(
			turnDid(calls, new Map(), new Set(), new Set(["1", "2"])),
		).toEqual({ ...none, edited: 1, names: ["a.ts"] });
		expect(
			turnDid(calls.slice(0, 2), new Map(), new Set(), new Set(["1", "2"])),
		).toBeNull();
	});

	it("are all counted when one command ran without being asked about", () => {
		expect(
			turnDid([run("1"), run("2")], new Map(), new Set(), new Set(["1"])),
		).toEqual({ ...none, ran: 2 });
	});

	it("are named by the ask a yes closes", () => {
		expect(
			workOf({
				runId: "r",
				branchId: "main",
				path: [],
				seq: 1,
				ts: "",
				kind: "permission_answer",
				askId: "ask-1",
				outcome: "approved",
			}),
		).toEqual({ calls: [], approved: "ask-1" });
	});
});

describe("fixed: failures that a later try of the same call made good", () => {
	const fixedOf = (tries: [ReturnType<typeof call>, boolean][]) =>
		turnDid(
			tries.map(([c]) => c),
			new Map(tries.map(([c, ok]) => end(c.id, ok))),
		)?.fixed;
	const make = (id: number, command = "make check") =>
		call(`${id}`, "bash", { command });

	it("counts 60 failures of one command once it passes", () => {
		const tries: [ReturnType<typeof call>, boolean][] = Array.from(
			{ length: 60 },
			(_, i) => [make(i), false],
		);
		expect(fixedOf([...tries, [make(60), true]])).toBe(60);
	});

	it("counts a failed edit once the same edit passes", () => {
		const args = { path: "src/a.ts", old_string: "x", new_string: "y" };
		expect(
			fixedOf([
				[call("1", "edit", args), false],
				[call("2", "edit", args), true],
			]),
		).toBe(1);
	});

	const long = "x".repeat(200);
	it.each([
		["a pass came before the failure", "make a", true, "make a", false],
		["another command passed", "make a", false, "make b", true],
		[
			"a command passed that only shares the first 200 characters",
			`${long} one`,
			false,
			`${long} three`,
			true,
		],
	])("is absent when %s", (_case, first, ok, second, then) => {
		expect(
			fixedOf([
				[make(1, first), ok],
				[make(2, second), then],
			]),
		).toBeUndefined();
	});
});
