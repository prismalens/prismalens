// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The line under a message the agent got while it worked. */
import type { CanonicalEvent, MessageOrigin } from "@prismalens/wire";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { deriveTranscript } from "@/lib/thread-events";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { Transcript } from "./Transcript";

/** The previews answer with Connected apps on, or off. */
const previews = (on = true) => [
	{
		id: "connected-apps",
		label: "Connected apps",
		sentence: "Let another app on this computer start threads and read them.",
		on,
		problem: null,
		turnedOff: { says: "Apps are cut off at once.", stopsWork: false },
		issue: null,
	},
];

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to }: { children: ReactNode; to: string }) => (
		<a href={to}>{children}</a>
	),
	useNavigate: () => () => {},
}));

// What a hint says is kept on a wrapper where a case can read it.
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children, label }: { children: ReactNode; label: string }) => (
		<span data-hint={label}>{children}</span>
	),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
	globalThis.ResizeObserver = class ResizeObserver {
		observe() {}
		unobserve() {}
		disconnect() {}
	};
}

const RUN = "00000000-0000-0000-0000-0000000000aa";
const PEER = "cccccccc-0000-4000-8000-000000000003";
const READ = "The agent read this while it worked";
const WENT_ON =
	"The agent went on working after it got this. It can't say it read it";

const person: MessageOrigin = { kind: "person" };
const app: MessageOrigin = { kind: "app", id: "app-1", name: "Deploy bot" };
const thread: MessageOrigin = {
	kind: "thread",
	id: PEER,
	name: "Fix the login page",
	link: `/threads/${PEER}`,
};
const beta: MessageOrigin = {
	kind: "thread",
	id: "cccccccc-0000-4000-8000-000000000004",
	name: "Beta",
};

const event = (seq: number, over: Record<string, unknown>) =>
	({
		runId: RUN,
		branchId: "main",
		path: [],
		seq,
		ts: `2026-11-12T00:00:0${seq}Z`,
		...over,
	}) as unknown as CanonicalEvent;
const said = (
	seq: number,
	text: string,
	origin: MessageOrigin,
	over: Record<string, unknown> = {},
) =>
	event(seq, {
		kind: "operator_message",
		text,
		mode: "queue",
		delivered: true,
		origin,
		...over,
	});

type Sender = "your own" | "an app's" | "another thread's" | "an inbound row";

/** The events of one message from `sender`, with `over` on its delivery. */
function from(sender: Sender, over: Record<string, unknown>) {
	if (sender === "an inbound row") {
		const inbound = event(2, {
			kind: "message_inbound",
			messageId: "in-1",
			source: "schedule",
			state: "queued",
			arrivedAt: "2026-11-12T00:00:02Z",
			text: "check the pool",
			line: "Scheduled",
		});
		return [
			inbound,
			said(
				3,
				"check the pool",
				{ kind: "schedule" },
				{
					messageId: "in-1",
					...over,
				},
			),
		];
	}
	const origin =
		sender === "your own" ? person : sender === "an app's" ? app : thread;
	return [said(2, "check the pool", origin, { messageId: "m-2", ...over })];
}
const ROW: Record<Sender, string> = {
	"your own": "transcript-operator",
	"an app's": "transcript-operator",
	"another thread's": "tree-message",
	"an inbound row": "transcript-inbound",
};
const SENDERS = Object.keys(ROW) as Sender[];
const steeredMidTurn = { mode: "now", midTurn: true };

async function show(events: CanonicalEvent[]) {
	const items = deriveTranscript(
		[said(1, "look at checkout", person), ...events],
		{
			run: {
				id: RUN,
				kind: "chat",
				status: "completed",
				live: false,
				completedAt: events.at(-1)?.ts ?? null,
			},
			nodes: () => true,
		},
	);
	const drawn = await renderWithApp(
		<Transcript items={items} agent="Codex" chat />,
		{ api: { "previews.list": previews(false) } },
	);
	drawn.acknowledgeUnmocked();
	await waitForUi(() => expect(drawn.queryClient.isFetching()).toBe(0));
	const all = (id: string) => [
		...drawn.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	const lines = () =>
		all("steer-line").map((l) => [
			l.textContent,
			l.closest("[data-hint]")?.getAttribute("data-hint"),
		]);
	return { all, lines };
}

/** The row of the message under test: the last of its kind on the page. */
const rowOf = (d: Awaited<ReturnType<typeof show>>, sender: Sender) => {
	const row = d.all(ROW[sender]).at(-1);
	if (!row?.textContent?.includes("check the pool"))
		throw new Error(`no ${ROW[sender]} with the message`);
	return row;
};

describe.each(SENDERS)("%s message", (sender) => {
	it.each<[string, object, string]>([
		["read", {}, READ],
		["gone on after", { wentOn: true }, WENT_ON],
	])("says Steered under it once %s", async (_how, over, why) => {
		const d = await show(from(sender, { ...steeredMidTurn, ...over }));

		expect(d.lines()).toEqual([["Steered", why]]);
		expect(
			rowOf(d, sender).contains(d.all("steer-line")[0] as HTMLElement),
		).toBe(true);
	});

	it("has no such line when it starts a turn", async () => {
		const d = await show(from(sender, {}));

		rowOf(d, sender);
		expect(d.lines()).toEqual([]);
	});

	// Its own sender sending it now is no news, so your own message has one case.
	it.each<[string, MessageOrigin, string]>(
		(
			[
				["you", person, "Steered by you"],
				["another thread", beta, "Steered by Beta"],
			] as [string, MessageOrigin, string][]
		).filter(([who]) => sender !== "your own" || who !== "you"),
	)("names %s as who steered it, once", async (_who, nowBy, words) => {
		const d = await show(from(sender, { ...steeredMidTurn, nowBy }));

		expect(d.lines()).toEqual([[words, READ]]);
		expect(rowOf(d, sender).textContent).not.toContain("sent now by");
	});

	it("still says who sent it now when it was not steered", async () => {
		const d = await show(from(sender, { mode: "now", nowBy: beta }));

		expect(rowOf(d, sender).textContent).toContain("sent now by Beta");
		expect(d.lines()).toEqual([]);
	});
});

it("marks neither a steered message nor the one before it as sent now", async () => {
	const d = await show([
		said(2, "check the pool", person, { messageId: "m-2", ...steeredMidTurn }),
	]);

	expect(
		d
			.all("transcript-operator")
			.map((r) => [
				r.querySelector('[data-testid="steer-line"]')?.textContent ?? null,
				!!r.querySelector('[data-testid="transcript-steered"]'),
			]),
	).toEqual([
		[null, false],
		["Steered", false],
	]);
});

it("keeps the arrow, and no line, on a message Send now stopped the work for", async () => {
	const d = await show([
		said(2, "check the pool", person, { messageId: "m-2", mode: "now" }),
	]);

	expect(d.lines()).toEqual([]);
	expect(
		d.all("transcript-steered").map((e) => e.getAttribute("aria-label")),
	).toEqual(["Delivery: Sent now: stopped the agent's step"]);
});
