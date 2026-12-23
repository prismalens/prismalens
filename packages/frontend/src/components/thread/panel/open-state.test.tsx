// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { openStates } from "./open-state";
import type { PullRequestView } from "./PullRequests";

type Args = Parameters<typeof openStates>[0];
const none: Args = {
	totals: null,
	facts: { prs: [], subagents: [] },
	shells: 0,
};
const pr = (id: string, tone: PullRequestView["tone"]) =>
	({ id, tone }) as PullRequestView;
const agent = (
	sessionId: string,
	state: Args["facts"]["subagents"][number]["state"],
) => ({ sessionId, title: sessionId, state });
const text = (node: unknown) =>
	renderToStaticMarkup(<>{node as ReactElement}</>).replace(/<[^>]*>/g, "");
const propsOf = (node: unknown) => {
	if (!isValidElement(node)) throw new Error("no mark");
	return node.props;
};

describe("openStates", () => {
	it.each([null, { added: 0, removed: 0 }])(
		"holds nothing for a thread with totals %o, no shells, PRs or sub-agents",
		(totals) => {
			expect(openStates({ ...none, totals })).toEqual({});
		},
	);

	it.each([
		[7, 2, "+7 −2", "7 lines added, 2 removed"],
		[1, 0, "+1 −0", "1 line added, 0 removed"],
		[0, 3, "+0 −3", "0 lines added, 3 removed"],
	])(
		"counts %i added and %i removed lines for Changes",
		(added, removed, count, said) => {
			const out = openStates({ ...none, totals: { added, removed } });
			expect(Object.keys(out)).toEqual(["changes"]);
			expect(text(out.changes?.count)).toBe(count);
			expect(out.changes?.said).toBe(said);
		},
	);

	it.each([
		[1, "1 shell open"],
		[2, "2 shells open"],
	])("counts %i running shells for Terminal", (shells, said) => {
		expect(openStates({ ...none, shells })).toStrictEqual({
			terminal: { count: shells, word: "open", said },
		});
	});

	const ALL = [
		pr("u", "unknown"),
		pr("m", "merged"),
		pr("c", "closed"),
		pr("d", "draft"),
		pr("o", "open"),
		pr("r", "ready"),
		pr("a", "attention"),
		pr("f", "failing"),
		pr("f2", "failing"),
	];
	it.each([
		["failing", 0, 2, "failing", "2 failing", "text-danger", "f"],
		[
			"attention",
			2,
			1,
			"needs attention",
			"1 needs attention",
			"text-warn",
			"a",
		],
		["ready", 3, 1, "ready", "1 ready", undefined, "r"],
		["open", 4, 1, "open", "1 open", undefined, "o"],
		["draft", 5, 1, "draft", "1 draft", undefined, "d"],
	])(
		"shows the %s pull requests ahead of the quieter ones",
		(_, dropped, count, word, said, tone, first) => {
			const prs = ALL.slice(0, ALL.length - dropped);
			const state = openStates({
				...none,
				facts: { prs, subagents: [] },
			})["pull-requests"];
			expect([state?.count, state?.word, state?.said, state?.tone]).toEqual([
				count,
				word,
				said,
				tone,
			]);
			expect(propsOf(state?.mark)).toEqual({
				pr: prs.find((p) => p.id === first),
			});
		},
	);

	it("shows nothing for pull requests that are merged, closed or unknown", () => {
		expect(
			openStates({
				...none,
				facts: { prs: ALL.slice(0, 3), subagents: [] },
			}),
		).toEqual({});
	});

	const AGENTS = [
		agent("s", "cancelled"),
		agent("c", "completed"),
		agent("f", "failed"),
		agent("r1", "running"),
		agent("r2", "running"),
	];
	it.each([
		["running", 5, 2, "working", "2 working", undefined],
		["failed", 3, 1, "failed", "1 failed", "text-danger"],
		["completed", 2, 1, "done", "1 done", undefined],
	] as const)(
		"shows the %s sub-agents ahead of the quieter ones",
		(shown, length, count, word, said, tone) => {
			const state = openStates({
				...none,
				facts: { prs: [], subagents: AGENTS.slice(0, length) },
			})["sub-agents"];
			expect([state?.count, state?.word, state?.said, state?.tone]).toEqual([
				count,
				word,
				said,
				tone,
			]);
			expect(propsOf(state?.mark)).toEqual({ state: shown });
		},
	);

	it("shows nothing for stopped sub-agents alone", () => {
		expect(
			openStates({
				...none,
				facts: { prs: [], subagents: AGENTS.slice(0, 1) },
			}),
		).toEqual({});
	});
});
