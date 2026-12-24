// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { WaitingMessage } from "@/lib/investigation-events";
import { renderWithApp } from "@/test/render";
import { type HeldLine, RunDock } from "./RunDock";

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
const dock = (
	held: HeldLine | null,
	rows: WaitingMessage[] = queued,
	viewOnly = false,
) => (
	<>
		<button type="button" data-testid="elsewhere">
			elsewhere
		</button>
		<RunDock
			asks={[]}
			queued={rows}
			held={held}
			runId="r1"
			agent="Claude"
			viewOnly={viewOnly}
		/>
	</>
);
const q = (id: string) =>
	document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (el: HTMLElement | null) => act(async () => el?.click());

describe("the heading over messages a pause holds", () => {
	it("stands above the waiting list, only while something is held and waits", async () => {
		const app = await renderWithApp(dock({ paused: paused() }));
		const line = q("dock-paused");
		const list = q("dock-queued");
		expect(list).not.toBeNull();
		expect(line && list && line.compareDocumentPosition(list)).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
		await app.rerender(dock(null));
		expect(q("dock-queued")).not.toBeNull();
		expect(q("dock-paused")).toBeNull();
		await app.rerender(dock({ paused: paused() }, []));
		expect(q("dock-paused")).toBeNull();
	});

	it.each<[string, HeldLine, string]>([
		["a person's Stop", { paused: paused() }, "Paused when you stopped it"],
		[
			"a named thread",
			{ paused: paused({ kind: "thread", name: "Release notes" }) },
			"Paused by Release notes",
		],
		[
			"a named app",
			{ paused: paused({ kind: "app", name: "Deploy bot" }) },
			"Paused by Deploy bot",
		],
		[
			"a thread with no name",
			{ paused: paused({ kind: "thread" }) },
			"Paused by another thread",
		],
		[
			"an app with no name",
			{ paused: paused({ kind: "app" }) },
			"Paused by a connected app",
		],
		[
			"a failed run",
			{ paused: paused(undefined, "failed_run") },
			"Paused: the last run failed",
		],
		[
			"a failed run whose failure is on screen",
			{ paused: paused(undefined, "failed_run"), failureShown: true },
			"Paused",
		],
		[
			"one paused job",
			{ paused: paused(), jobs: 1 },
			"Paused when you stopped it, with 1 job",
		],
		[
			"two paused jobs",
			{ paused: paused(), jobs: 2 },
			"Paused when you stopped it, with 2 jobs",
		],
	])("says why for %s", async (_name, held, words) => {
		await renderWithApp(dock(held));
		expect(q("dock-paused-why")?.textContent).toBe(words);
	});

	it.each<[string, HeldLine | null]>([
		["paused", { paused: paused() }],
		["running", null],
	])(
		"offers a view-only device no way to send, edit or withdraw while %s",
		async (_name, held) => {
			const rows = [{ ...queued[0], canSendNow: true } as WaitingMessage];
			const actions = () =>
				Array.from(document.querySelectorAll('[data-testid^="queued-"]')).map(
					(b) => b.getAttribute("aria-label"),
				);
			const app = await renderWithApp(dock(held, rows));
			expect(actions()).toEqual(["Send now", "Edit", "Withdraw"]);
			await app.rerender(dock(held, rows, true));
			expect(actions()).toEqual([]);
			expect(q("composer-queued")?.textContent).toBe("Check the logs");
			await act(async () =>
				q("composer-queued")?.dispatchEvent(
					new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
				),
			);
			expect(document.querySelector('[role="menu"]')).toBeNull();
		},
	);

	it("offers Resume only when it can lift the pause", async () => {
		const onResume = vi.fn();
		const app = await renderWithApp(dock({ paused: paused() }));
		expect(q("dock-paused")).not.toBeNull();
		expect(q("dock-paused-resume")).toBeNull();
		await app.rerender(dock({ paused: paused(), onResume }));
		expect(q("dock-paused-resume")?.textContent).toBe("Resume");
		await press(q("dock-paused-resume"));
		expect(onResume).toHaveBeenCalledTimes(1);
	});

	it("keeps focus and does nothing when pressed while resuming", async () => {
		const onResume = vi.fn();
		const app = await renderWithApp(dock({ paused: paused(), onResume }));
		q("dock-paused-resume")?.focus();
		await app.rerender(dock({ paused: paused(), onResume, pending: true }));
		await press(q("dock-paused-resume"));
		expect(onResume).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(q("dock-paused-resume"));
		expect(q("dock-paused-resume")?.hasAttribute("disabled")).toBe(false);
	});

	it("says a failed Resume as the list's one alert", async () => {
		await renderWithApp(
			dock({ paused: paused(), onResume: vi.fn(), error: "Still closing." }),
		);
		expect(
			[...document.querySelectorAll('[role="alert"]')].map(
				(a) => a.textContent,
			),
		).toEqual(["Still closing."]);
	});

	it("hands focus on once when the heading goes while Resume has it", async () => {
		const onFocusLost = vi.fn();
		const held = { paused: paused(), onResume: vi.fn(), onFocusLost };
		const app = await renderWithApp(dock(held));
		q("dock-paused-resume")?.focus();
		await app.rerender(dock(null));
		expect(onFocusLost).toHaveBeenCalledTimes(1);
	});

	it("leaves focus alone when the heading goes and focus is elsewhere", async () => {
		const onFocusLost = vi.fn();
		const held = { paused: paused(), onResume: vi.fn(), onFocusLost };
		const app = await renderWithApp(dock(held));
		q("elsewhere")?.focus();
		await app.rerender(dock(null));
		expect(q("dock-paused")).toBeNull();
		expect(onFocusLost).not.toHaveBeenCalled();
	});
});
