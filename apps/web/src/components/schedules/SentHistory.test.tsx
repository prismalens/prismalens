// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiMap, type ApiRequest, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { SentHistory } from "./SentHistory";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		to,
		params,
		hash,
		children,
		...props
	}: {
		to: string;
		params: { id: string };
		hash?: string;
		children?: ReactNode;
	}) => (
		<a
			href={`${to.replace("$id", params.id)}${hash ? `#${hash}` : ""}`}
			{...props}
		>
			{children}
		</a>
	),
}));

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 10, 4, 12, 0));
});
afterEach(() => {
	vi.useRealTimers();
});

const at = (year: number, month: number, day: number, h: number, m = 0) =>
	new Date(year, month - 1, day, h, m).toISOString();

const message = (threadId: string, over: object = {}) => ({
	threadId,
	title: `Title ${threadId}`,
	key: null,
	at: at(2026, 11, 4, 9, 5),
	reply: null,
	...over,
});
const page = (
	messages: object[],
	nextCursor: string | null = null,
	older: {
		total: number;
		days: { day: string; count: number }[];
	} | null = null,
) => ({ messages, nextCursor, older });
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Draws the history on a fake API that records what each read asks. */
async function show(threadId: string | null, answer: (n: number) => object) {
	const asked: unknown[] = [];
	const route = threadId ? "threads.cronMessages" : "schedules.messages";
	const api: ApiMap = {
		[route]: ({ params, query }: ApiRequest) => {
			asked.push({ ...params, ...query });
			return answer(asked.length);
		},
	};
	const app = await renderWithApp(
		<SentHistory id={threadId ? "j1" : "s1"} threadId={threadId} />,
		{ api },
	);
	return { ...app, asked };
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const rows = () =>
	Array.from(
		document.querySelectorAll('[data-testid="schedule-sent-row"]'),
		(a) => [
			a.textContent,
			a.getAttribute("href"),
			a.getAttribute("aria-label"),
		],
	);
const button = (words: string) =>
	Array.from(document.querySelectorAll("button")).find(
		(b) => b.textContent?.trim() === words,
	);
const press = async (words: string) => {
	const b = button(words);
	if (!b) throw new Error(`no button ${words}`);
	await act(async () => b.click());
};
const settled = (check: () => void) => waitForUi(check);

describe("the messages a schedule sent", () => {
	it.each([
		["that starts new threads", null, { id: "s1", limit: "10", tz }],
		["in a thread", "t1", { id: "t1", jobId: "j1", limit: "10", tz }],
	])(
		"of a schedule %s are read ten at a time from its own list, in the viewer's zone",
		async (_, threadId, first) => {
			const app = await show(threadId, () => page([message("t1")]));
			await settled(() => expect(q("schedule-sent")).not.toBeNull());
			expect(app.asked).toEqual([first]);
			expect(app.calls).toEqual([
				threadId ? "threads.cronMessages" : "schedules.messages",
			]);
		},
	);

	const long = page([message("a", { reply: "New" })], "c1", {
		total: 23,
		days: [
			{ day: "2026-11-04", count: 2 },
			{ day: "2026-11-02", count: 21 },
		],
	});

	it("say what is left of a day and each older day in one line with its count", async () => {
		await show(null, () => long);
		await settled(() => expect(q("schedule-sent")).not.toBeNull());
		expect(
			Array.from(document.querySelectorAll("section"), (s) => [
				s.querySelector("h3")?.textContent,
				s.querySelector('[data-testid="schedule-sent-rest"]')?.textContent,
			]),
		).toEqual([
			["Today", "2 earlier"],
			["Mon 2 Nov", "21 messages"],
		]);
	});

	it.each([
		[
			"the rest of a day from where the first page stopped",
			"2 earlier",
			{ day: "2026-11-04", cursor: "c1" },
		],
		["a whole day from its start", "21 messages", { day: "2026-11-02" }],
	])("open %s", async (_, words, query) => {
		const app = await show("t1", (n) =>
			n === 1
				? long
				: page([message("b", { reply: "Old", at: at(2026, 11, 2, 8, 0) })]),
		);
		await settled(() => expect(button(words)).toBeDefined());
		await press(words);
		await settled(() => expect(rows()).toHaveLength(2));
		expect(app.asked.at(-1)).toEqual({
			id: "t1",
			jobId: "j1",
			limit: "100",
			tz,
			...query,
		});
		expect(button(words)).toBeUndefined();
	});

	it("keep the rows when a day fails to open, and Retry reads it again", async () => {
		await show(null, (n) => {
			if (n === 1) return long;
			if (n === 2) throw new Error("The host said no.");
			return page([message("b", { at: at(2026, 11, 2, 8, 0) })]);
		});
		await settled(() => expect(button("21 messages")).toBeDefined());
		await press("21 messages");
		await settled(() => expect(q("state-problem")).not.toBeNull());
		expect(q("state-problem")?.textContent).toBe("The host said no.Retry");
		expect(rows().map((r) => r[1])).toEqual(["/threads/a"]);
		await press("Retry");
		await settled(() => expect(rows()).toHaveLength(2));
		expect(q("state-problem")).toBeNull();
	});

	it("are grouped by day, newest first, with the year once it is another year", async () => {
		await show("t1", () =>
			page([
				message("a", { reply: "A", at: at(2026, 11, 4, 9, 5) }),
				message("b", { reply: "B", at: at(2026, 11, 4, 0, 0) }),
				message("c", { reply: "C", at: at(2026, 11, 3, 23, 59) }),
				message("d", { reply: "D", at: at(2026, 11, 2, 7, 0) }),
				message("e", { reply: "E", at: at(2025, 12, 31, 7, 0) }),
			]),
		);
		await settled(() => expect(q("schedule-sent")).not.toBeNull());
		expect(
			Array.from(document.querySelectorAll("section"), (s) => [
				s.querySelector("h3")?.textContent,
				Array.from(s.querySelectorAll("a"), (a) => a.textContent),
			]),
		).toEqual([
			["Today", ["09:05A", "00:00B"]],
			["Yesterday", ["23:59C"]],
			["Mon 2 Nov", ["07:00D"]],
			["Wed, 31 Dec 2025", ["07:00E"]],
		]);
	});

	it("in a thread say the reply's first line and open the thread at the message", async () => {
		await show("t1", () =>
			page([
				message("t1", { key: "k1", reply: "All green" }),
				message("t1", { key: "k2", at: at(2026, 11, 4, 8, 0) }),
				message("t1", { at: at(2026, 11, 4, 7, 0), reply: "Queued" }),
			]),
		);
		await settled(() => expect(q("schedule-sent")).not.toBeNull());
		expect(rows()).toEqual([
			["09:05All green", "/threads/t1#item-k1", null],
			["08:00", "/threads/t1#item-k2", "Open the 08:00 message, no reply yet"],
			["07:00Queued", "/threads/t1", null],
		]);
	});

	it("that started threads say each thread's title, or New thread, and link to it", async () => {
		await show(null, () =>
			page([
				message("a", { title: "Pool report", reply: "not shown" }),
				message("b", { title: null, at: at(2026, 11, 4, 8, 0) }),
				message("c", { title: "  ", at: at(2026, 11, 4, 7, 0) }),
			]),
		);
		await settled(() => expect(q("schedule-sent")).not.toBeNull());
		expect(rows()).toEqual([
			["09:05Pool report", "/threads/a", null],
			["08:00New thread", "/threads/b", null],
			["07:00New thread", "/threads/c", null],
		]);
	});

	it("say Nothing sent yet when there are none", async () => {
		await show(null, () => page([]));
		await settled(() => expect(q("schedule-sent-none")).not.toBeNull());
		expect(q("schedule-sent-none")?.textContent).toBe("Nothing sent yet");
		expect(q("schedule-sent")).toBeNull();
	});

	it.each([
		["that starts new threads", null],
		["in a thread", "t1"],
	])(
		"of a schedule %s show a failed read with Retry, which reads again",
		async (_, threadId) => {
			await show(threadId, (n) => {
				if (n === 1) throw new Error("The host said no.");
				return page([message("a", { reply: "Back" })]);
			});
			await settled(() => expect(q("state-problem")).not.toBeNull());
			expect(q("state-problem")?.textContent).toBe("The host said no.Retry");
			expect(q("schedule-sent-none")).toBeNull();
			await press("Retry");
			await settled(() => expect(rows()).toHaveLength(1));
			expect(q("state-problem")).toBeNull();
		},
	);
});
