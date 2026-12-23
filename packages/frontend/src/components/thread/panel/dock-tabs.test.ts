// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	CLOSES_KEPT,
	closeTabs,
	keepTab,
	markUsed,
	NO_TABS,
	type OpenAsk,
	openIn,
	reopen,
	type TabsState,
} from "./dock-tabs";
import type { DockTab } from "./panel-layout";

const file = (id: string, key: string): DockTab => ({ id, type: "file", key });
const glance = (id: string, key: string): DockTab => ({
	...file(id, key),
	temporary: true,
});
const state = (
	tabs: DockTab[],
	used: string[] = tabs.map((t) => t.id),
): TabsState => ({ tabs, used, closes: [] });

const ask = (key: string, over: Partial<OpenAsk> = {}): OpenAsk => ({
	type: "file",
	key,
	from: "list",
	...over,
});

const places: Record<string, { group: string; index: number }> = {
	a: { group: "g1", index: 0 },
	b: { group: "g1", index: 1 },
	c: { group: "g2", index: 0 },
	d: { group: "g2", index: 1 },
};
const where = (id: string) => places[id] ?? { group: "g1", index: 0 };

describe("openIn: a thing already open", () => {
	const two = state(
		[file("v1", "r:a"), file("v2", "r:a"), file("o", "r:b")],
		["o", "v2", "v1"],
	);

	it("returns its last used view and adds no tab", () => {
		const got = openIn(two, ask("r:a"), {
			id: "new",
			beside: [],
			glances: true,
		});
		expect(got).toEqual({
			id: "v2",
			state: { ...two, used: ["v2", "o", "v1"] },
		});
	});

	it("opens a new tab for a different key", () => {
		const got = openIn(two, ask("r:c", { from: "key" }), {
			id: "new",
			beside: [],
			glances: true,
		});
		expect(got).toEqual({
			id: "new",
			state: {
				tabs: [...two.tabs, file("new", "r:c")],
				used: ["new", "o", "v2", "v1"],
				closes: [],
			},
		});
	});

	it("makes a second view when asked for another", () => {
		const got = openIn(two, ask("r:b", { another: true }), {
			id: "new",
			beside: [],
			glances: true,
		});
		expect(got).toEqual({
			id: "new",
			state: {
				tabs: [...two.tabs, file("new", "r:b")],
				used: ["new", "o", "v2", "v1"],
				closes: [],
			},
		});
	});

	it("turns a temporary tab opened a second time into one that stays", () => {
		const got = openIn(state([glance("g", "r:a")]), ask("r:a"), {
			id: "new",
			beside: ["g"],
			glances: true,
		});
		expect(got.id).toBe("g");
		expect(got.state.tabs).toStrictEqual([file("g", "r:a")]);
	});
});

describe("openIn: a glance", () => {
	const before = state([
		file("stays", "r:s"),
		glance("there", "r:t"),
		glance("here", "r:h"),
	]);
	const beside = ["stays", "here"];

	it.each(["list", "link"] as const)(
		"from a %s is temporary and replaces only the temporary tab beside it",
		(from) => {
			const got = openIn(before, ask("r:n", { from }), {
				id: "new",
				beside,
				glances: true,
			});
			expect(got).toEqual({
				id: "new",
				replaces: "here",
				state: {
					tabs: [
						file("stays", "r:s"),
						glance("there", "r:t"),
						glance("new", "r:n"),
					],
					used: ["new", "stays", "there"],
					closes: [],
				},
			});
		},
	);

	it("replaces nothing when the tabs beside it all stay", () => {
		const got = openIn(before, ask("r:n"), {
			id: "new",
			beside: ["stays"],
			glances: true,
		});
		expect(got).toStrictEqual({
			id: "new",
			state: {
				tabs: [...before.tabs, glance("new", "r:n")],
				used: ["new", "stays", "there", "here"],
				closes: [],
			},
		});
	});

	it.each([
		["from a key", { from: "key" }, true],
		["from plus", { from: "plus" }, true],
		["with glances off", {}, false],
		["asked as another view", { another: true }, true],
	] as const)(
		"%s is not temporary and replaces nothing",
		(_, over, glances) => {
			const got = openIn(before, ask("r:n", over), {
				id: "new",
				beside,
				glances,
			});
			expect(got).toStrictEqual({
				id: "new",
				state: {
					tabs: [...before.tabs, file("new", "r:n")],
					used: ["new", "stays", "there", "here"],
					closes: [],
				},
			});
		},
	);

	it("of a type that does not allow it is not temporary and replaces nothing", () => {
		const got = openIn(
			before,
			{ type: "changes", from: "list" },
			{ id: "new", beside, glances: true },
		);
		expect(got).toStrictEqual({
			id: "new",
			state: {
				tabs: [...before.tabs, { id: "new", type: "changes" }],
				used: ["new", "stays", "there", "here"],
				closes: [],
			},
		});
	});
});

describe("keepTab and markUsed", () => {
	it("clears temporary for that id only", () => {
		const got = keepTab(state([glance("x", "r:x"), glance("y", "r:y")]), "x");
		expect(got.tabs).toStrictEqual([file("x", "r:x"), glance("y", "r:y")]);
	});

	it("moves an id to the front once", () => {
		const got = markUsed(
			state([file("a", "1"), file("b", "2"), file("c", "3")]),
			"c",
		);
		expect(got.used).toEqual(["c", "a", "b"]);
	});
});

const a = file("a", "1");
const b = file("b", "2");
const c = file("c", "3");
const d = file("d", "4");
const four = state([a, b, c, d], ["d", "c", "b", "a"]);

describe("closeTabs", () => {
	it("puts many ids away as one close and ignores an unknown id", () => {
		const got = closeTabs(four, ["a", "nope", "c"], where);
		expect(got).toEqual({
			tabs: [b, d],
			used: ["d", "b"],
			closes: [
				[
					{ tab: a, group: "g1", index: 0 },
					{ tab: c, group: "g2", index: 0 },
				],
			],
		});
	});

	it("returns the same state when every id is unknown", () => {
		expect(closeTabs(four, ["nope", "none"], where)).toBe(four);
	});

	it("keeps 10 closes and drops the oldest", () => {
		expect(CLOSES_KEPT).toBe(10);
		const ids = Array.from({ length: 11 }, (_, i) => `t${i}`);
		let s = state(ids.map((id) => file(id, id)));
		for (const id of ids) s = closeTabs(s, [id], where);
		expect(s.closes.map((close) => close.map((x) => x.tab.id))).toEqual([
			["t10"],
			["t9"],
			["t8"],
			["t7"],
			["t6"],
			["t5"],
			["t4"],
			["t3"],
			["t2"],
			["t1"],
		]);
	});
});

describe("reopen", () => {
	const first = closeTabs(four, ["a"], where);
	const second = closeTabs(first, ["d", "b"], where);

	it("undoes the last close when no id is given", () => {
		const got = reopen(second);
		expect(got.back).toEqual([
			{ tab: b, group: "g1", index: 1 },
			{ tab: d, group: "g2", index: 1 },
		]);
		expect(got.state.tabs).toEqual([c, b, d]);
		expect(got.state.closes).toEqual([[{ tab: a, group: "g1", index: 0 }]]);
	});

	it("undoes the close that held the id and leaves the others", () => {
		const got = reopen(second, "a");
		expect(got.back).toEqual([{ tab: a, group: "g1", index: 0 }]);
		expect(got.state.tabs).toEqual([c, a]);
		expect(got.state.closes).toEqual([
			[
				{ tab: b, group: "g1", index: 1 },
				{ tab: d, group: "g2", index: 1 },
			],
		]);
	});

	it("orders what comes back by old index, each with its group", () => {
		const at: Record<string, { group: string; index: number }> = {
			a: { group: "g1", index: 2 },
			b: { group: "g2", index: 0 },
			c: { group: "g3", index: 1 },
		};
		const closed = closeTabs(
			four,
			["a", "b", "c"],
			(id) => at[id] ?? where(id),
		);
		expect(reopen(closed).back).toEqual([
			{ tab: b, group: "g2", index: 0 },
			{ tab: c, group: "g3", index: 1 },
			{ tab: a, group: "g1", index: 2 },
		]);
	});

	it("brings back exactly the closed tabs, even with another view of one open", () => {
		const v1 = file("v1", "same");
		const v2 = file("v2", "same");
		const v3 = file("v3", "same");
		const closed = closeTabs(state([v1, v2, v3]), ["v1", "v2"], where);
		const got = reopen(closed);
		expect(got.back.map((x) => x.tab)).toEqual([v1, v2]);
		expect(got.state.tabs).toEqual([v3, v1, v2]);
		expect(got.state.closes).toEqual([]);
	});

	it("leaves a tab opened after the close untouched", () => {
		const opened = openIn(first, ask("new-key"), {
			id: "n",
			beside: [],
			glances: true,
		}).state;
		expect(reopen(opened).state.tabs).toStrictEqual([
			b,
			c,
			d,
			glance("n", "new-key"),
			a,
		]);
	});

	it.each([
		["there is no close", four, undefined],
		["the id is in no close", second, "c"],
	])("changes nothing when %s", (_, before, id) => {
		const got = reopen(before, id);
		expect(got.back).toEqual([]);
		expect(got.state).toBe(before);
	});

	it("walks back two closes when done twice", () => {
		const once = reopen(second);
		const twice = reopen(once.state);
		expect(twice.back).toEqual([{ tab: a, group: "g1", index: 0 }]);
		expect(twice.state.tabs).toEqual([c, b, d, a]);
		expect(twice.state.closes).toEqual([]);
	});

	it("has nothing to undo where no tab was ever opened", () => {
		expect(reopen(NO_TABS)).toEqual({ state: NO_TABS, back: [] });
	});
});
