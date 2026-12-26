// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The box above the message field for a message the agent was given while it works. */
import type { ThreadLine } from "@prismalens/contracts";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { formatDayClock } from "@/lib/format-time";
import {
	handedMessages,
	lineMessages,
	unsureMessages,
} from "@/lib/investigation-events";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
import { RunDock } from "./RunDock";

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
			<RunDock
				asks={[]}
				onItsWay={handedMessages(stored)}
				unsure={unsureMessages(stored)}
				queued={lineMessages(stored)}
				runId="run-1"
				agent="Claude"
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
			"investigations.sendMessageNow": ({ body }: { body: unknown }) => {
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
	it("shows its words, that it is not read yet with its age, and no buttons", async () => {
		const at = new Date(Date.now() - 3 * 60_000).toISOString();
		const d = await dock({
			handed: [
				{
					messageId: "h-1",
					text: "check the pool",
					label: null,
					origin: { kind: "person" },
					at,
					handedAt: at,
					attachments: [],
					why: { code: "handed_over", text: WHY },
				},
			],
		});

		const rows = d.all("handed-row");
		expect(rows).toHaveLength(1);
		expect(
			rows[0].querySelector('[data-testid="unsure-text"]')?.textContent,
		).toBe("check the pool");
		expect(
			rows[0].querySelector('[data-testid="unsure-why"]')?.textContent,
		).toBe(`${WHY} · 3 min`);
		expect(
			[...rows[0].querySelectorAll("button")].map((b) =>
				b.getAttribute("data-testid"),
			),
		).toEqual(["unsure-text"]);
		expect(d.all("unsure-row")).toEqual([]);
	});

	it("shows once: in its old place while the pointer is on the list, then above it", async () => {
		const d = await dock({ takesNow: true, messages: [waiting("joins")] });
		const pointer = (type: "pointerover" | "pointerout") =>
			act(async () => {
				d.all("waiting-list")[0].dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerType: "mouse",
						relatedTarget: document.body,
					}),
				);
			});
		await pointer("pointerover");

		await d.next({ takesNow: true, handed: [handedOver] });

		expect(d.all("waiting-gone").map((e) => e.textContent)).toEqual([
			"Handed over",
		]);
		expect(d.all("handed-row")).toEqual([]);

		await pointer("pointerout");

		expect(d.all("waiting-row")).toEqual([]);
		expect(d.all("unsure-text").map((e) => e.textContent)).toEqual([
			"waiting one",
		]);
	});

	it("is not listed once the line has none", async () => {
		const d = await dock({});

		expect(d.all("handed-list")).toEqual([]);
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
	/** The name is held to a third of the row and cut there; the words have their own box beside it. */
	const parts = (words: Element) => {
		const [name, text] = [...words.children];
		return [
			["max-w-[33%]", "shrink-0", "truncate"].filter((c) =>
				name?.classList.contains(c),
			),
			name?.textContent?.trim(),
			text?.textContent,
			text?.classList.contains("min-w-0"),
		];
	};
	const capped = [
		["max-w-[33%]", "shrink-0", "truncate"],
		`${NAME}:`,
		"check the pool",
		true,
	];

	it.each([
		[
			"a waiting row",
			{
				messages: [
					{ ...waiting("joins"), text: "check the pool", origin: from, at },
				],
			},
			"waiting-row",
			"waiting-text",
		],
		["a handed row", { handed: [given] }, "handed-row", "unsure-text"],
		["an unread row", { unsure: [given] }, "unsure-row", "unsure-text"],
	])("leaves the words beside it on %s", async (_name, line, row, words) => {
		const d = await dock(line);

		const found = d.all(row)[0]?.querySelector(`[data-testid="${words}"]`);
		if (!found) throw new Error(`no ${words} in ${row}`);
		expect(parts(found)).toEqual(capped);
	});

	it("is given in full, with when it was written, once a waiting row is opened", async () => {
		const d = await dock({
			messages: [{ ...waiting("joins"), origin: from, at }],
		});

		await act(async () => d.all("waiting-text")[0].click());

		expect(
			[...d.all("waiting-full")[0].querySelectorAll("p")].at(-1)?.textContent,
		).toBe(`From ${NAME}. Written ${formatDayClock(at, Date.now())}`);
	});
});
