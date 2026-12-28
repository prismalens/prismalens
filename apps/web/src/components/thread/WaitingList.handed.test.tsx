// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A message the agent was given while it works, at the end of the conversation. */
import type { ThreadLine } from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	handedMessages,
	lineMessages,
	unsureMessages,
} from "@/lib/thread-events";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { WaitingList } from "./WaitingList";

// What a hint says is kept on a wrapper where a case can read it.
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children, label }: { children: ReactNode; label: string }) => (
		<span data-hint={label}>{children}</span>
	),
}));

const WHY = "Sent, not read yet";

const waiting = (now: "joins" | "waits" | "stops") => ({
	messageId: "w-1",
	text: "waiting one",
	label: null,
	origin: { kind: "person" },
	at: "2026-12-25T09:02:00.000Z",
	attachments: [],
	why: { code: "after_turn", text: "Waits for this turn" },
	can: ["send_now"],
	now,
});

const handedOver = {
	messageId: "w-1",
	text: "waiting one",
	label: null,
	origin: { kind: "person" },
	at: "2026-12-25T09:02:00.000Z",
	handedAt: "2026-12-25T09:03:00.000Z",
	attachments: [],
	why: { code: "handed_over", text: WHY },
};

async function dock(line: Record<string, unknown>) {
	const sent: unknown[] = [];
	const box = (over: Record<string, unknown>) => {
		const stored = {
			paused: null,
			messages: [],
			...over,
		} as unknown as ThreadLine;
		return (
			<WaitingList
				given={handedMessages(stored)}
				unsure={unsureMessages(stored)}
				queued={lineMessages(stored)}
				runId="run-1"
				editing={{
					open: null,
					placeOf: () => null,
					start: () => {},
					cancel: () => {},
					changed: () => {},
					save: async () => {},
					removed: () => {},
					pending: false,
				}}
			/>
		);
	};
	const app = await renderWithApp(box(line), {
		api: {
			"previews.list": [],
			"threadRuns.sendMessageNow": ({ body }: { body: unknown }) => {
				sent.push(body);
				return { state: "next" };
			},
		},
	});
	const all = (id: string) => [
		...app.container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
	];
	const next = (over: Record<string, unknown>) => app.rerender(box(over));
	return { ...app, all, sent, next };
}

describe("a handed message", () => {
	const given = (seconds: number) => {
		const at = new Date(Date.now() - seconds * 1000).toISOString();
		return {
			handed: [{ ...handedOver, text: "check the pool", at, handedAt: at }],
		};
	};

	it("shows its words and that it is not read yet, with no buttons", async () => {
		const d = await dock(given(3 * 60));

		const rows = d.all("handed-row");
		expect(rows).toHaveLength(1);
		expect(rows[0].querySelector("p")?.textContent).toBe("check the pool");
		expect(d.all("steer-line").map((e) => e.textContent)).toEqual([
			"Steering · 3 min",
		]);
		expect(
			d.all("steer-line")[0]?.closest("[data-hint]")?.getAttribute("data-hint"),
		).toBe(WHY);
		expect([...rows[0].querySelectorAll("button")]).toEqual([]);
		expect(d.all("waiting-row")).toEqual([]);
		expect(d.all("unsure-row")).toEqual([]);
	});

	it.each<[number, string]>([
		[59, ""],
		[60, " · 1 min"],
		[59 * 60, " · 59 min"],
		[60 * 60, " · 1 h"],
		[23 * 3600, " · 23 h"],
		[24 * 3600, " · 1 d"],
	])("says after %i seconds the age as %j", async (seconds, age) => {
		const d = await dock(given(seconds));

		expect(d.all("steer-line")[0]?.textContent).toBe(`Steering${age}`);
	});

	it("stands above the messages that wait", async () => {
		const d = await dock({
			handed: [{ ...handedOver, messageId: "h-1", text: "given one" }],
			messages: [waiting("joins")],
		});

		expect(
			[
				...d.container.querySelectorAll(
					'[data-testid="handed-row"], [data-testid="waiting-row"]',
				),
			].map((e) => e.getAttribute("data-testid")),
		).toEqual(["handed-row", "waiting-row"]);
	});

	it("is not listed once the line has none", async () => {
		const d = await dock({});

		expect(d.all("handed-row")).toEqual([]);
	});
});

describe("Send now on a waiting row", () => {
	it.each([
		["joins", { keepWork: true }],
		["waits", { keepWork: true }],
		["stops", {}],
	] as const)(
		"tells the server to keep the work only where the turn goes on: %s",
		async (now, expected) => {
			const d = await dock({ takesNow: true, messages: [waiting(now)] });
			const press = d.container.querySelector<HTMLButtonElement>(
				`[data-testid="queued-sendNow"]`,
			);
			if (!press) throw new Error("no Send now button");

			await act(async () => press.click());
			await waitForUi(() => expect(d.sent).toHaveLength(1));

			expect((d.sent[0] as { keepWork?: boolean } | undefined)?.keepWork).toBe(
				(expected as { keepWork?: boolean }).keepWork,
			);
		},
	);
});

describe("a long sender name", () => {
	const NAME = "Deploy bot for the checkout service in the European region";
	const at = "2026-12-25T09:02:00.000Z";
	const from = { kind: "app", id: "app-1", name: NAME };
	const given = {
		messageId: "h-1",
		text: "check the pool",
		label: null,
		origin: from,
		at,
		handedAt: at,
		attachments: [],
		why: { code: "no_sign", text: "May not have been read" },
		can: ["dismiss"],
	};

	it("leaves the words beside it on an unread row", async () => {
		const d = await dock({ unsure: [given] });

		const [name, text] = [
			...(d
				.all("unsure-row")[0]
				?.querySelectorAll('[data-testid="unsure-text"] [data-full-text]') ??
				[]),
		];
		expect(
			["max-w-[33%]", "shrink-0", "truncate"].map((c) =>
				name?.classList.contains(c),
			),
		).toEqual([true, true, true]);
		expect([name?.textContent?.trim(), text?.textContent]).toEqual([
			`${NAME}:`,
			"check the pool",
		]);
	});

	it.each([
		[
			"a waiting row",
			{
				messages: [
					{ ...waiting("joins"), text: "check the pool", origin: from, at },
				],
			},
			"waiting-row",
		],
		["a handed row", { handed: [given] }, "handed-row"],
	])(
		"is given whole on %s, on a line above the words",
		async (_n, line, row) => {
			const d = await dock(line);

			// The app's name also asks for its page; no preview answers here.
			d.acknowledgeUnmocked();
			const found = d.all(row)[0];
			const words = found?.querySelector("p");
			expect(words?.textContent).toBe("check the pool");
			expect(found?.textContent).toContain(NAME);
			expect(words?.textContent).not.toContain(NAME);
			// The name wraps, never cut off.
			expect(
				[...(found?.querySelectorAll("span") ?? [])].some(
					(e) =>
						e.classList.contains("[overflow-wrap:anywhere]") &&
						e.textContent?.includes(NAME),
				),
			).toBe(true);
		},
	);
});
