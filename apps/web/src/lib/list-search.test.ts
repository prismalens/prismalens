// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it } from "vitest";
import { matchesSearch, searchWords } from "./list-search.js";
import type { ListNode } from "./thread-list.js";

const node = (thread: Record<string, unknown>): ListNode =>
	({
		id: String(thread.title),
		thread: { harness: "claude-code", latestText: null, ...thread },
		info: { status: "working" },
	}) as unknown as ListNode;

const pr = (tone: string) => ({ number: 7, tone });
const nodes = [
	node({ title: "Alpha", pr: pr("open") }),
	node({ title: "Bravo", pr: pr("failing") }),
	node({ title: "Charlie", pr: pr("ready") }),
	node({ title: "Delta", pr: pr("attention") }),
	node({ title: "Echo", pr: pr("draft") }),
	node({ title: "Foxtrot", pr: pr("merged") }),
	node({ title: "Golf", pr: pr("closed") }),
	node({ title: "Hotel", pr: pr("unknown") }),
	node({ title: "India", startedBy: { id: "a", title: "Alpha", via: "agent" } }),
	node({ title: "Juliet", startedBy: { id: "a", title: "Alpha", via: "fork" } }),
	node({ title: "Open the draft for a merged agent" }),
	node({ title: "Kilo", harness: "cursor-agent" }),
	node({ title: "Lima, a closed case" }),
];
const found = (q: string) =>
	nodes.filter((n) => matchesSearch(n, searchWords(q))).map((n) => n.id);
const titled = "Open the draft for a merged agent";

it.each([
	["open", ["Alpha", "Bravo", "Charlie", "Delta", titled]],
	["draft", ["Echo", titled]],
	["merged", ["Foxtrot", titled]],
	["closed", ["Golf", "Lima, a closed case"]],
])("finds threads whose PR is %s, and titles that say it", (q, ids) => {
	expect(found(q)).toEqual(ids);
});

it.each([
	["agent", ["India", titled]],
	["agents", ["India"]],
])("%s finds the threads an agent started, not every thread an agent runs", (q, ids) => {
	expect(found(q)).toEqual(ids);
});

it("matches these words from their start only", () => {
	expect(found("pen")).toEqual([titled]);
	expect(found("gent")).toEqual([titled]);
});

it("takes them together with other words", () => {
	expect(found("open brav")).toEqual(["Bravo"]);
	expect(found("agents started india")).toEqual(["India"]);
});
