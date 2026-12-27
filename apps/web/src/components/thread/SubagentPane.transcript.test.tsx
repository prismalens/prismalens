// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import {
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { deriveSteps } from "@/components/run/run-steps";
import { Transcript } from "@/components/thread/Transcript";
import { runAppCommand } from "@/lib/app-commands";
import type { SubagentView } from "@/lib/subagents";
import { deriveTranscript } from "@/lib/thread-events";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SubagentPane } from "./SubagentPane";

// A probe list that draws every row: there is no viewport to window here.
vi.mock("virtua", async () => {
	const { forwardRef, useImperativeHandle } = await import("react");
	return {
		Virtualizer: forwardRef(function VirtualizerProbe(
			{ children }: { children: ReactNode },
			ref,
		) {
			useImperativeHandle(ref, () => ({
				scrollToIndex: () => {},
				findItemIndex: () => 0,
				getItemOffset: () => 0,
				getItemSize: () => 40,
				scrollOffset: 0,
				viewportSize: 800,
			}));
			return <ol data-testid="windowed">{children}</ol>;
		}),
	};
});

const RUN_ID = "00000000-0000-4000-8000-000000000001";
const base = (seq: number, path: string[]) => ({
	runId: RUN_ID,
	branchId: "run",
	path,
	seq,
	label: null,
	ts: `2026-11-06T10:00:0${seq}.000Z`,
});
const say = (seq: number, path: string[], text: string): CanonicalEvent => ({
	kind: "agent_step",
	...base(seq, path),
	text,
	toolCalls: [],
});
const events: CanonicalEvent[] = [
	{
		kind: "agent_step",
		...base(1, ["s1"]),
		text: "",
		toolCalls: [
			{
				toolCallId: "c1",
				name: "Read",
				args: { file_path: "/work/checkout/src/pool.ts" },
			},
		],
	},
	{
		kind: "tool_result",
		...base(2, ["s1"]),
		result: {
			name: "Read",
			toolCallId: "c1",
			toolCategory: "file",
			source: "Read",
			ok: true,
			preview: "max = 5",
		},
	},
	{
		kind: "subagent",
		...base(3, ["s1"]),
		sessionId: "s2",
		phase: "started",
		title: "Count the connections",
		state: "running",
	},
	say(4, ["s1", "s2"], "Counting."),
	say(5, ["s1"], "The limit is in https://example.com/pool here."),
];
const agent: SubagentView = {
	sessionId: "s1",
	parent: [],
	title: "Check the pool",
	task: null,
	state: "running",
	canCancel: false,
	step: null,
	startedAt: "2026-11-06T10:00:00Z",
	textCapped: false,
};

beforeEach(() => localStorage.clear());

/** Two reads, so they stand under one line that folds. */
const twoReads: CanonicalEvent[] = [
	{
		kind: "agent_step",
		...base(1, ["s1"]),
		text: "",
		toolCalls: ["pool.ts", "limit.ts"].map((file) => ({
			toolCallId: file,
			name: "Read",
			args: { file_path: `/work/checkout/src/${file}` },
		})),
	},
	...["pool.ts", "limit.ts"].map(
		(file, i): CanonicalEvent => ({
			kind: "tool_result",
			...base(2 + i, ["s1"]),
			result: {
				name: "Read",
				toolCallId: file,
				toolCategory: "file",
				source: "Read",
				ok: true,
				preview: "max = 5",
			},
		}),
	),
	say(4, ["s1"], "Both agree."),
];

/** One page has one query client, and what it folds is kept with it. */
let queryClient: QueryClient;
beforeEach(() => {
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
});

async function draw(shown = events, stored?: CanonicalEvent[]) {
	const opened = { helper: vi.fn(), link: vi.fn() };
	const router = createRouter({ routeTree: createRootRoute() });
	const { container, acknowledgeUnmocked } = await renderWithApp(
		<RouterContextProvider router={router}>
			<SubagentPane
				runId={RUN_ID}
				agent={agent}
				events={shown}
				live={false}
				cwd="/work/checkout"
				onOpenSubagent={opened.helper}
				links={{ threadId: RUN_ID, href: () => "/there", open: opened.link }}
			/>
		</RouterContextProvider>,
		{
			queryClient,
			api: {
				...(stored && {
					"threadRuns.subagentEvents": { events: stored, capped: false },
				}),
				"threads.resolveLinks": {
					targets: [{ type: "url", href: "https://example.com/pool" }],
				},
			},
		},
	);
	acknowledgeUnmocked();
	const all = (id: string) => [
		...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	return { all, opened, container };
}

it("a helper it started is one line that opens that helper, and the helper's words stay out", async () => {
	const { all, opened, container } = await draw();
	expect(all("subagent-open").map((b) => b.textContent)).toEqual([
		"Count the connections",
	]);
	expect(container.textContent).not.toContain("Counting.");
	await act(async () => all("subagent-open")[0]?.click());
	expect(opened.helper.mock.calls).toEqual([["s2"]]);
});

it("opens its links through the page, as the main conversation does", async () => {
	const { container, opened } = await draw();
	const link = () =>
		[...container.querySelectorAll("a")].find((a) =>
			a.textContent?.includes("example.com/pool"),
		);
	await waitForUi(() => expect(link()?.getAttribute("href")).toBe("/there"));
	await act(async () => link()?.click());
	expect(opened.link.mock.calls).toEqual([
		[{ type: "url", href: "https://example.com/pool" }],
	]);
});

it("names a file from the thread's folder", async () => {
	const { all, container } = await draw();
	expect(all("transcript-tools")[0]?.textContent).toContain("repo/src");
	expect(container.textContent).not.toContain("/work/checkout");
});

it("keeps its own folds, apart from the main conversation's under the same keys", async () => {
	const mine = twoReads.map((e) => ({ ...e, path: [] }) as CanonicalEvent);
	const drawMain = async () => {
		const { container } = await renderWithApp(
			<Transcript
				runId={RUN_ID}
				items={deriveTranscript(mine)}
				agent="Agent"
				steps={{
					all: deriveSteps(mine),
					open: new Set(),
					onToggle: () => {},
					highlight: null,
					flagged: new Set(),
				}}
			/>,
			{ queryClient },
		);
		return () =>
			container.querySelector<HTMLElement>(
				'[data-testid="transcript-tools"] button',
			);
	};
	const work = (d: Awaited<ReturnType<typeof draw>>) =>
		d.all("transcript-tools")[0]?.querySelector("button");
	const main = await drawMain();
	expect(main()?.getAttribute("aria-expanded")).toBe("false");
	const first = await draw(twoReads);
	expect(work(first)?.getAttribute("aria-expanded")).toBe("false");
	await act(async () => work(first)?.click());
	expect(work(first)?.getAttribute("aria-expanded")).toBe("true");
	expect(main()?.getAttribute("aria-expanded")).toBe("false");
	expect((await drawMain())()?.getAttribute("aria-expanded")).toBe("false");

	const again = await draw(twoReads);
	expect(work(again)?.getAttribute("aria-expanded")).toBe("true");
});

it("reads its stored steps when the window holds only its start and its helpers' work", async () => {
	const start: CanonicalEvent = {
		kind: "subagent",
		...base(6, []),
		sessionId: "s1",
		phase: "state",
		title: "Check the pool",
		state: "running",
	};
	const { container } = await draw(
		[{ ...start, path: ["s1"] }, say(7, ["s1", "s2"], "Counting on.")],
		events,
	);
	await waitForUi(() =>
		expect(container.textContent).toContain("The limit is in"),
	);
});

it("draws its rows windowed, and leaves Expand all to the page", async () => {
	const { all } = await draw();
	expect(all("windowed").length).toBe(1);
	const level = all("transcript")[0]?.dataset.level;
	await act(async () => runAppCommand("expandAll"));
	expect(all("transcript")[0]?.dataset.level).toBe(level);
});
