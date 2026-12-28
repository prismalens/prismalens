// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { ORPCError } from "@orpc/client";
/** The messages the agent may not have read, as the end of the conversation shows them. */
import type { ThreadLine } from "@prismalens/wire";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { lineMessages, unsureMessages } from "@/lib/thread-events";
import { type ApiMap, renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { WaitingList } from "./WaitingList";

type Unsure = NonNullable<ThreadLine["unsure"]>[number];

const WHY = "May not have been read: the turn ended without a sign it was read";
const LONG = `check the pool\n${"and the queue behind it ".repeat(20)}to the end`;

const unread = (messageId: string, over: Partial<Unsure> = {}): Unsure => ({
	messageId,
	text: LONG,
	label: null,
	origin: { kind: "person" },
	at: "2026-12-25T09:00:00.000Z",
	handedAt: "2026-12-25T09:01:00.000Z",
	attachments: [],
	quotes: [],
	references: [],
	why: { code: "no_sign", text: WHY },
	can: ["send_again", "dismiss"],
	...over,
});

async function dock(
	unsure: Unsure[],
	{ api = {}, viewOnly = false }: { api?: ApiMap; viewOnly?: boolean } = {},
) {
	const line = {
		paused: null,
		unsure,
		messages: [
			{
				messageId: "w-1",
				text: "waiting one",
				label: null,
				origin: { kind: "person" },
				at: "2026-12-25T09:02:00.000Z",
				attachments: [],
				why: { code: "behind", text: "Behind another message" },
				can: ["edit"],
			},
		],
	} as unknown as ThreadLine;
	const editing = {
		open: null,
		placeOf: () => null,
		start: () => {},
		cancel: () => {},
		changed: () => {},
		save: async () => {},
		removed: () => {},
		pending: false,
	};
	const app = await renderWithApp(
		<WaitingList
			editing={editing}
			unsure={unsureMessages(line)}
			queued={lineMessages(line)}
			runId="run-1"
			viewOnly={viewOnly}
		/>,
		{ api: { "previews.list": [], ...api } },
	);
	const all = (id: string) => [
		...app.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	const one = (id: string) => {
		const [found] = all(id);
		if (!found) throw new Error(`nothing has the test id ${id}`);
		return found;
	};
	const failure = () =>
		app.container.querySelector('[role="alert"]')?.textContent ?? null;
	return { ...app, all, one, failure };
}

const click = (el: HTMLElement) => act(async () => el.click());

describe("a message the agent may not have read", () => {
	it("shows its words and why, with Send again and Dismiss", async () => {
		const d = await dock([unread("m-1")]);

		expect(d.one("unsure-text").textContent).toBe(LONG);
		expect(d.one("unsure-why").textContent).toBe(WHY);
		expect([
			d.one("unsure-sendAgain").textContent,
			d.one("unsure-dismiss").textContent,
		]).toEqual(["Send again", "Dismiss"]);
		expect(d.failure()).toBeNull();
	});

	it("from another sender names it before the words", async () => {
		const d = await dock([
			unread("m-1", {
				text: "check the pool",
				origin: { kind: "app", id: "app-1", name: "Claude Code" },
			}),
		]);

		expect(d.one("unsure-text").textContent).toBe(
			"Claude Code: check the pool",
		);
		// Both can be read whole when cut.
		expect(
			[...d.one("unsure-text").querySelectorAll("[data-full-text]")].map(
				(e) => e.textContent,
			),
		).toEqual(["Claude Code: ", "check the pool"]);
	});

	it("is cut to one line until clicked, then shows the full text", async () => {
		const d = await dock([unread("m-1")]);
		const words = d.one("unsure-text");
		const cut = () => [
			words.getAttribute("aria-expanded"),
			!!words.querySelector('[dir="auto"] [data-full-text]'),
		];
		expect(cut()).toEqual(["false", true]);

		await click(words);

		expect(cut()).toEqual(["true", false]);
		expect(words.textContent).toBe(LONG);
	});

	it("says how many files it carries", async () => {
		const d = await dock([
			unread("m-1", {
				attachments: [
					{ id: "a-1", name: "one.txt", mimeType: "text/plain", size: 3 },
					{ id: "a-2", name: "two.txt", mimeType: "text/plain", size: 3 },
				] as Unsure["attachments"],
			}),
		]);

		expect(d.one("unsure-row").textContent).toContain("Files: 2");
	});

	it.each([
		{
			button: "unsure-sendAgain",
			route: "threadRuns.sendMessageAgain",
			answer: { messageId: "m-2" },
		},
		{
			button: "unsure-dismiss",
			route: "threadRuns.dismissMessage",
			answer: { state: "dismissed" },
		},
	])(
		"asks $route for that row's message when $button is pressed",
		async ({ button, route, answer }) => {
			const asked: unknown[] = [];
			const d = await dock([unread("m-1"), unread("m-9")], {
				api: {
					[route]: ({ params }: { params: Record<string, string> }) => {
						asked.push(params);
						return answer;
					},
				},
			});

			await click(d.all(button)[1]);

			await waitForUi(() =>
				expect(asked).toEqual([{ id: "run-1", messageId: "m-9" }]),
			);
			expect(d.failure()).toBeNull();
		},
	);

	it.each([
		{ button: "unsure-sendAgain", route: "threadRuns.sendMessageAgain" },
		{ button: "unsure-dismiss", route: "threadRuns.dismissMessage" },
	])(
		"says why under the rows when $button fails",
		async ({ button, route }) => {
			const why = "This message was already sent again or dismissed";
			const d = await dock([unread("m-1")], {
				api: {
					[route]: () => {
						throw new ORPCError("ALREADY_SETTLED", {
							status: 409,
							message: why,
						});
					},
				},
			});

			await click(d.one(button));

			await waitForUi(() => expect(d.failure()).toBe(why));
			expect(d.all("unsure-row")).toHaveLength(1);
		},
	);

	it("has no buttons on a view-only device, and still says what and why", async () => {
		const d = await dock([unread("m-1")], { viewOnly: true });

		expect([d.all("unsure-sendAgain"), d.all("unsure-dismiss")]).toEqual([
			[],
			[],
		]);
		expect([
			d.one("unsure-text").textContent,
			d.one("unsure-why").textContent,
		]).toEqual([LONG, WHY]);
	});

	it("is listed above the messages that wait, oldest first", async () => {
		const d = await dock([
			unread("m-1", { text: "older" }),
			unread("m-2", { text: "newer" }),
		]);

		const order = [
			...d.container.querySelectorAll(
				'[data-testid="unsure-text"], [data-testid="waiting-text"] p',
			),
		];
		expect(order.map((el) => el.textContent)).toEqual([
			"older",
			"newer",
			"waiting one",
		]);
	});
});

describe("a message the agent kept", () => {
	const WORDS = "Goes with your next message";
	const kept = (messageId: string) =>
		unread(messageId, {
			why: { code: "kept", text: WORDS },
			can: ["send_now"],
		});
	const ids = ["unsure-sendNow", "unsure-sendAgain", "unsure-dismiss"];
	/** The entries the row's right-click menu draws. */
	async function menu(row: HTMLElement) {
		await act(async () => {
			row.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		await waitForUi(() =>
			expect(
				document.querySelector('[data-testid^="menu-unsure."]'),
			).not.toBeNull(),
		);
		return [
			"menu-unsure.sendNow",
			"menu-unsure.sendAgain",
			"menu-unsure.dismiss",
		].map(
			(id) =>
				document.querySelector(`[data-testid="${id}"]`)?.textContent ?? null,
		);
	}

	it("has one button and one menu entry, Send now", async () => {
		const d = await dock([kept("m-1")]);

		expect(d.one("unsure-why").textContent).toBe(WORDS);
		expect(ids.map((id) => d.all(id).map((b) => b.textContent))).toEqual([
			["Send now"],
			[],
			[],
		]);
		expect(await menu(d.one("unsure-row"))).toEqual([
			expect.stringContaining("Send now"),
			null,
			null,
		]);
	});

	it("leaves an ordinary unread message Send again and Dismiss, and no Send now", async () => {
		const d = await dock([unread("m-1")]);

		expect(ids.map((id) => d.all(id).map((b) => b.textContent))).toEqual([
			[],
			["Send again"],
			["Dismiss"],
		]);
		expect(await menu(d.one("unsure-row"))).toEqual([
			null,
			expect.stringContaining("Send again"),
			expect.stringContaining("Dismiss"),
		]);
	});

	it("asks the Send again route for that row's message when Send now is pressed", async () => {
		const asked: unknown[] = [];
		const d = await dock([kept("m-1"), kept("m-9")], {
			api: {
				"threadRuns.sendMessageAgain": ({
					params,
				}: {
					params: Record<string, string>;
				}) => {
					asked.push(params);
					return { messageId: "m-2" };
				},
			},
		});

		await click(d.all("unsure-sendNow")[1] as HTMLElement);

		await waitForUi(() =>
			expect(asked).toEqual([{ id: "run-1", messageId: "m-9" }]),
		);
		expect(d.failure()).toBeNull();
	});
});
