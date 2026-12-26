// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { WaitingMessage } from "@/lib/investigation-events";
import { renderWithApp } from "@/test/render";
import { type HeldLine, WaitingList } from "./WaitingList";

vi.mock("@/components/shared/Hint", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/components/shared/Hint")>()),
	Hint: ({ children, meta }: { children: ReactNode; meta?: ReactNode }) => (
		<span>
			{children}
			{meta && <span data-testid="hint-meta">{meta}</span>}
		</span>
	),
}));

type By = HeldLine["paused"]["by"];

const queued: WaitingMessage[] = [
	{
		key: "m1",
		messageId: "m1",
		text: "Check the logs",
		attachments: [],
		why: "Waiting",
	},
];
const paused = (
	by: object = { kind: "person" },
	cause: "stop" | "failed_run" = "stop",
): HeldLine["paused"] => ({
	by: by as By,
	cause,
	since: "2026-11-12T10:00:00.000Z",
});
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
const dock = (
	held: HeldLine | null,
	rows: WaitingMessage[] = queued,
	viewOnly = false,
) => (
	<>
		<button type="button" data-testid="elsewhere">
			elsewhere
		</button>
		<WaitingList
			queued={rows}
			held={held}
			runId="r1"
			editing={editing}
			viewOnly={viewOnly}
		/>
	</>
);
const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null) => act(async () => el?.click());

describe("the reason and Continue over held messages", () => {
	it("stands on the first row, only while something is held and waits", async () => {
		const two = [...queued, { ...queued[0], key: "m2", messageId: "m2" }];
		const app = await renderWithApp(dock({ paused: paused() }, two));
		expect(
			[...document.querySelectorAll('[data-testid="waiting-row"]')].map(
				(r) => !!r.querySelector('[data-testid="line-held"]'),
			),
		).toEqual([true, false]);
		await app.rerender(dock(null));
		expect(q("waiting-row")).not.toBeNull();
		expect(q("line-held")).toBeNull();
		await app.rerender(dock({ paused: paused() }, []));
		expect(q("line-held")).toBeNull();
		expect(q("waiting-row")).toBeNull();
	});

	it.each<[string, HeldLine, string]>([
		["a person's Stop", { paused: paused() }, "You stopped the thread"],
		[
			"a named thread",
			{ paused: paused({ kind: "thread", name: "Release notes" }) },
			"Release notes stopped the thread",
		],
		[
			"a named app",
			{ paused: paused({ kind: "app", name: "Deploy bot" }) },
			"Deploy bot stopped the thread",
		],
		[
			"a thread with no name",
			{ paused: paused({ kind: "thread" }) },
			"Another thread stopped the thread",
		],
		[
			"an app with no name",
			{ paused: paused({ kind: "app" }) },
			"A connected app stopped the thread",
		],
		[
			"a failed run",
			{ paused: paused(undefined, "failed_run") },
			"The last run failed",
		],
	])("says why for %s", async (_name, held, words) => {
		await renderWithApp(dock(held));
		expect(q("line-held")?.textContent).toBe(words);
		// Cut short, the reason can still be read whole.
		expect(q("line-held")?.querySelector("[data-full-text]")?.textContent).toBe(
			words,
		);
	});

	it("counts on Continue the messages that will go, leaving out one being edited and one the hold lets by", async () => {
		const onContinue = vi.fn();
		const rows = [
			...queued,
			{ ...queued[0], key: "m2", messageId: "m2", editId: "e1" },
			{ ...queued[0], key: "m3", messageId: "m3" },
			{ ...queued[0], key: "m4", messageId: "m4", passesHold: true },
		] as WaitingMessage[];
		await renderWithApp(dock({ paused: paused(), onContinue }, rows));
		expect(q("line-continue")?.textContent).toBe("Continue (2)");
		await press(q("line-continue"));
		expect(onContinue).toHaveBeenCalledTimes(1);
	});

	it.each([
		[1, "1 schedule or update goes on too"],
		[2, "2 schedules and updates go on too"],
	])(
		"says on Continue that %i stopped with it go on too",
		async (jobs, words) => {
			await renderWithApp(
				dock({ paused: paused(), onContinue: vi.fn(), jobs }),
			);
			// Continue's own hint: the held reason has one too.
			expect(
				q("line-continue")?.parentElement?.querySelector(
					'[data-testid="hint-meta"]',
				)?.textContent,
			).toBe(words);
		},
	);

	it.each([
		["held", { paused: paused() }],
		["running", null],
	] as [string, HeldLine | null][])(
		"offers a view-only device no button on the list while %s",
		async (_name, held) => {
			const rows = [{ ...queued[0], canSendNow: true } as WaitingMessage];
			const actions = () =>
				Array.from(document.querySelectorAll('[data-testid^="queued-"]')).map(
					(b) => b.getAttribute("aria-label"),
				);
			const app = await renderWithApp(dock(held, rows));
			expect(actions()).toEqual(["Send now", "Edit", "Remove"]);
			await app.rerender(dock(held, rows, true));
			expect(actions()).toEqual([]);
			expect(q("line-continue")).toBeNull();
			expect(q("waiting-text")?.textContent).toBe("Check the logs");
			await act(async () =>
				q("waiting-row")?.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				),
			);
			expect(document.querySelector('[role="menu"]')).toBeNull();
		},
	);

	it("keeps focus and does nothing when Continue is pressed while pending", async () => {
		const onContinue = vi.fn();
		const app = await renderWithApp(dock({ paused: paused(), onContinue }));
		q("line-continue")?.focus();
		await app.rerender(dock({ paused: paused(), onContinue, pending: true }));
		await press(q("line-continue"));
		expect(onContinue).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(q("line-continue"));
		expect(q("line-continue")?.hasAttribute("disabled")).toBe(false);
	});

	it("says a failed Continue as the list's one alert", async () => {
		await renderWithApp(
			dock({ paused: paused(), onContinue: vi.fn(), error: "Still closing." }),
		);
		expect(
			[...document.querySelectorAll('[role="alert"]')].map(
				(a) => a.textContent,
			),
		).toEqual(["Still closing."]);
	});

	it("hands focus on once when the reason goes while Continue has it", async () => {
		const onFocusLost = vi.fn();
		const held = { paused: paused(), onContinue: vi.fn(), onFocusLost };
		const app = await renderWithApp(dock(held));
		q("line-continue")?.focus();
		await app.rerender(dock(null));
		expect(onFocusLost).toHaveBeenCalledTimes(1);
	});

	it("leaves focus alone when the reason goes and focus is elsewhere", async () => {
		const onFocusLost = vi.fn();
		const held = { paused: paused(), onContinue: vi.fn(), onFocusLost };
		const app = await renderWithApp(dock(held));
		q("elsewhere")?.focus();
		await app.rerender(dock(null));
		expect(q("line-held")).toBeNull();
		expect(onFocusLost).not.toHaveBeenCalled();
	});
});
