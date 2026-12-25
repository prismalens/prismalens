// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, StoppedBy } from "@prismalens/contracts";
import { describe, expect, it, vi } from "vitest";
import { formatClock } from "@/lib/format-time";
import {
	deriveTranscript,
	type TranscriptRun,
} from "@/lib/investigation-events";
import { renderWithApp } from "@/test/render";
import { previews } from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { Transcript } from "./Transcript";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		search,
		"data-testid": testId,
	}: {
		children: React.ReactNode;
		to: string;
		params?: { id?: string };
		search?: Record<string, string>;
		"data-testid"?: string;
	}) => {
		const path = params?.id ? to.replace("$id", params.id) : to;
		return (
			<a
				href={search ? `${path}?${new URLSearchParams(search)}` : path}
				data-testid={testId}
			>
				{children}
			</a>
		);
	},
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

const RUN = "00000000-0000-0000-0000-0000000000aa";
const STARTED = "2026-11-12T10:00:00.000Z";
const DONE = "2026-11-12T10:00:42.000Z";

const app: StoppedBy = { by: "app", id: "app-1", name: "Claude Code" };
const thread: StoppedBy = {
	by: "thread",
	id: "t-2",
	title: "Fix the flaky test",
};
const untitled: StoppedBy = { by: "thread", id: "t-2", title: null };
const blank: StoppedBy = { by: "thread", id: "t-2", title: "  " };

const event = (seq: number, over: Record<string, unknown>) =>
	({
		runId: RUN,
		branchId: "main",
		path: [],
		seq,
		ts: `2026-11-12T10:0${seq}:00.000Z`,
		...over,
	}) as unknown as CanonicalEvent;
const said = (seq: number) =>
	event(seq, {
		kind: "operator_message",
		text: `message ${seq}`,
		mode: "queue",
		delivered: true,
		origin: { kind: "person" },
	});
const ended = (seq: number, stoppedBy?: StoppedBy, message?: string) =>
	event(seq, {
		kind: "error",
		message: message ?? "investigation cancelled",
		...(stoppedBy ? { stoppedBy } : {}),
	});

async function show(
	events: CanonicalEvent[],
	run: Partial<TranscriptRun>,
	on = true,
) {
	const items = deriveTranscript(events, {
		run: { id: RUN, status: "cancelled", live: false, ...run },
	});
	const drawn = await renderWithApp(
		<Transcript
			items={items}
			agent="Codex"
			chat
			edit={{ block: null, send: () => {} }}
		/>,
		{ api: { "previews.list": previews(on) } },
	);
	await waitForUi(() => expect(drawn.queryClient.isFetching()).toBe(0));
	return [
		...drawn.container.querySelectorAll<HTMLElement>(
			'[data-testid="transcript-end"]',
		),
	];
}

/** Each link in an end line, as its test id, address and words. */
const links = (row: HTMLElement | undefined) =>
	[...(row?.querySelectorAll("a") ?? [])].map((a) => [
		a.getAttribute("data-testid"),
		a.getAttribute("href"),
		a.textContent,
	]);
const APP_LINK = [
	"transcript-app",
	"/settings?tab=apps&app=app-1",
	"Claude Code",
];
const threadLink = (words: string) => [
	"stopped-by-thread",
	"/threads/t-2",
	words,
];

const timed = { startedAt: STARTED, completedAt: DONE };

describe("a stopped run's end line", () => {
	it.each<[string, StoppedBy | undefined, boolean, string, string[][]]>([
		["the user", undefined, true, "Stopped by you", []],
		["an app, its preview on", app, true, "Stopped by Claude Code", [APP_LINK]],
		["an app, its preview off", app, false, "Stopped by Claude Code", []],
		[
			"a titled thread",
			thread,
			true,
			"Stopped by another thread, Fix the flaky test",
			[threadLink("Fix the flaky test")],
		],
		[
			"an untitled thread",
			untitled,
			true,
			"Stopped by another thread",
			[threadLink("another thread")],
		],
		[
			"a blank-titled thread",
			blank,
			true,
			"Stopped by another thread",
			[threadLink("another thread")],
		],
	])("names %s, when and after how long", async (_, by, on, words, linked) => {
		const [row] = await show(
			[ended(1, by)],
			{ kind: "report", stoppedBy: by, ...timed },
			on,
		);
		expect(row?.textContent).toBe(
			`${words} at ${formatClock(DONE)} after 42s.`,
		);
		expect(links(row)).toEqual(linked);
	});

	// A cancelled run's first stop and a chat turn's stop are drawn by separate paths.
	describe.each([
		["a cancelled run", "cancelled"],
		["a chat's turns", "completed"],
	])("in %s", (_, status) => {
		const turns = { kind: "chat", status };
		const words = (row: HTMLElement | undefined) =>
			row?.textContent?.split(" at ")[0];

		it.each<[string, StoppedBy, StoppedBy, string]>([
			["an app", app, app, "Stopped by Claude Code"],
			[
				"a thread",
				thread,
				thread,
				"Stopped by another thread, Fix the flaky test",
			],
		])("has no link once %s is gone", async (_, by, latest, line) => {
			const [row] = await show([ended(1, by)], {
				...turns,
				stoppedBy: { ...latest, gone: true },
			});
			expect(words(row)).toBe(line);
			expect(links(row)).toEqual([]);
		});

		it.each<[string, StoppedBy]>([
			["another app", { ...app, id: "app-9", gone: true }],
			[
				"a thread with the same id",
				{ by: "thread", id: "app-1", title: null, gone: true },
			],
		])("keeps its own link when %s is gone", async (_, latest) => {
			const [row] = await show([ended(1, app)], {
				...turns,
				stoppedBy: latest,
			});
			expect(links(row)).toEqual([APP_LINK]);
		});

		it("keeps each stop's own author: an app's, then the user's", async () => {
			const rows = await show(
				[said(1), ended(2, app), said(3), ended(4)],
				turns,
			);
			expect(rows.map((r) => r.textContent)).toEqual([
				`Stopped by Claude Code at ${formatClock("2026-11-12T10:02:00.000Z")}.`,
				`Stopped by you at ${formatClock("2026-11-12T10:04:00.000Z")}.`,
			]);
			expect(rows.map(links)).toEqual([[APP_LINK], []]);
		});

		it("keeps each stop's own author: the user's, then an app's", async () => {
			const rows = await show([said(1), ended(2), said(3), ended(4, app)], {
				...turns,
				stoppedBy: app,
			});
			expect(rows.map((r) => r.textContent)).toEqual([
				`Stopped by you at ${formatClock("2026-11-12T10:02:00.000Z")}.`,
				`Stopped by Claude Code at ${formatClock("2026-11-12T10:04:00.000Z")}.`,
			]);
			expect(rows.map(links)).toEqual([[], [APP_LINK]]);
		});
	});

	it.each<[string, StoppedBy, string, string[][]]>([
		["an app", app, "Stopped by Claude Code", [APP_LINK]],
		["a gone app", { ...app, gone: true }, "Stopped by Claude Code", []],
		[
			"a thread",
			thread,
			"Stopped by another thread, Fix the flaky test",
			[threadLink("Fix the flaky test")],
		],
	])(
		"of a run stopped in the queue names %s from its status",
		async (_, by, words, linked) => {
			const rows = await show([said(1)], {
				kind: "report",
				stoppedBy: by,
				completedAt: DONE,
			});
			expect(rows.map((r) => r.textContent)).toEqual([
				`${words} at ${formatClock(DONE)}.`,
			]);
			expect(links(rows[0])).toEqual(linked);
		},
	);

	const notStarted = "Stopped before the follow-up started.";
	const notHeld = "Stopped; no run held the follow-up.";
	it.each<[string, string, StoppedBy | undefined, string]>([
		[notStarted, "the user", undefined, "Stopped by you"],
		[notStarted, "an app", app, "Stopped by Claude Code"],
		[notHeld, "the user", undefined, "Stopped by you"],
		[notHeld, "an app", app, "Stopped by Claude Code"],
	])(
		"reads %s as a stop by %s, not a failure",
		async (message, _, by, words) => {
			const [row] = await show([ended(1, by, message)], {
				kind: "chat",
				status: "completed",
			});
			expect(row?.textContent).toBe(
				`${words} at ${formatClock("2026-11-12T10:01:00.000Z")}.`,
			);
			expect(row?.querySelector('[aria-label="Failed"]')).toBeNull();
		},
	);

	it("keeps a real failure marked Failed, with its next step and no author", async () => {
		const [row] = await show([ended(1, app, "the agent crashed.")], {
			kind: "chat",
			status: "failed",
			stoppedBy: app,
		});
		expect(row?.textContent).toBe(
			"The agent stopped: the agent crashed. Reply to try again.",
		);
		expect(row?.querySelector('[aria-label="Failed"]')).not.toBeNull();
		expect(links(row)).toEqual([]);
	});

	it("links an app the user renamed you, and never the user's own stop", async () => {
		const you: StoppedBy = { by: "app", id: "app-1", name: "you" };
		const rows = await show([said(1), ended(2, you), said(3), ended(4)], {
			kind: "chat",
		});
		expect(rows.map((r) => r.textContent?.split(" at ")[0])).toEqual([
			"Stopped by you",
			"Stopped by you",
		]);
		expect(rows.map(links)).toEqual([
			[["transcript-app", "/settings?tab=apps&app=app-1", "you"]],
			[],
		]);
	});
});
