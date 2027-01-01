// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WaitingMessage } from "@/lib/thread-events";
import { renderWithApp } from "@/test/render";
import { WaitingList } from "./WaitingList";

const change = vi.hoisted(() => ({
	openEdit: vi.fn(),
	cancelEdit: vi.fn(async () => {}),
	edit: vi.fn(async () => {}),
	withdraw: vi.fn(),
	restore: vi.fn(async () => {}),
	sendNow: vi.fn(async () => {}),
	place: vi.fn(async () => {}),
}));
vi.mock("@/lib/api/hooks/use-thread-line", () => ({
	useQueuedChanges: () => change,
}));

beforeEach(() => {
	for (const f of Object.values(change))
		f.mockReset().mockResolvedValue(undefined);
	change.withdraw.mockResolvedValue({ state: "withdrawn", undoMs: 8_000 });
	change.openEdit.mockImplementation(async (id: string) => ({
		editId: `edit-${id}`,
		text: `words of\n${id}`,
	}));
});

const message = (
	id: string,
	over: Partial<WaitingMessage> = {},
): WaitingMessage => ({
	key: id,
	messageId: id,
	text: `words of ${id}`,
	attachments: [],
	sendable: true,
	movable: true,
	...over,
});

async function list(messages: WaitingMessage[]) {
	const { container } = await renderWithApp(
		<WaitingList threadId="t-1" messages={messages} />,
	);
	const rows = () => [
		...container.querySelectorAll<HTMLElement>(
			'[data-testid="composer-queued"]',
		),
	];
	return {
		container,
		rows,
		button: (row: number, name: string) =>
			rows()[row]?.querySelector<HTMLButtonElement>(
				`button[aria-label="${name}"]`,
			) ?? null,
		field: () => container.querySelector("textarea"),
	};
}
const click = (el: HTMLElement | null) => act(async () => el?.click());

describe("the waiting messages", () => {
	it("name their sender when that isn't the person", async () => {
		const d = await list([message("a", { from: "Claude Code" }), message("b")]);
		expect(d.rows().map((r) => r.textContent)).toEqual([
			"Claude Code: words of a",
			"words of b",
		]);
	});

	it("move past their neighbour, and not past either end", async () => {
		const d = await list([message("a"), message("b"), message("c")]);
		await click(d.button(0, "Move up"));
		await click(d.button(2, "Move down"));
		expect(change.place).not.toHaveBeenCalled();
		await click(d.button(1, "Move up"));
		await click(d.button(1, "Move down"));
		await click(d.button(0, "Move down"));
		expect(change.place.mock.calls).toEqual([
			["b", "a"],
			["b", null],
			["a", "c"],
		]);
	});

	it("offer no move when there is only one", async () => {
		const d = await list([message("a")]);
		expect(d.button(0, "Move up")).toBeNull();
		expect(d.button(0, "Send now")).not.toBeNull();
	});

	it("can't be changed until they are saved", async () => {
		const d = await list([
			message("a", { messageId: undefined, movable: false }),
		]);
		for (const name of ["Send now", "Edit", "Withdraw"]) {
			expect(d.button(0, name)?.getAttribute("aria-disabled")).toBe("true");
			await click(d.button(0, name));
		}
		expect(d.field()).toBeNull();
		expect(change.sendNow).not.toHaveBeenCalled();
		expect(change.withdraw).not.toHaveBeenCalled();
	});

	it("keep an edit open on the Escape an input method takes, and end it on the next", async () => {
		const d = await list([message("a")]);
		await click(d.button(0, "Edit"));
		expect(d.field()?.value).toBe("words of\na");
		const pressEscape = (isComposing: boolean) =>
			act(async () => {
				d.field()?.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						isComposing,
					}),
				);
			});
		await pressEscape(true);
		expect(d.field()?.value).toBe("words of\na");
		expect(change.cancelEdit).not.toHaveBeenCalled();
		await pressEscape(false);
		expect(d.field()).toBeNull();
		expect(change.cancelEdit.mock.calls).toEqual([["a", "edit-a"]]);
		expect(document.activeElement).toBe(d.rows()[0]);
	});

	it("say why a change was refused, and keep the words typed", async () => {
		change.edit.mockRejectedValue(new Error("The agent has it already."));
		const d = await list([message("a")]);
		await click(d.button(0, "Edit"));
		await act(async () => d.container.querySelector("form")?.requestSubmit());
		expect(d.container.querySelector('[role="alert"]')?.textContent).toBe(
			"The agent has it already.",
		);
		expect(d.field()?.value).toBe("words of\na");
		expect(change.edit.mock.calls).toEqual([["a", "edit-a", "words of\na"]]);
	});

	it("say when one is being edited elsewhere: it can't be sent now, and Edit takes the edit over", async () => {
		const d = await list([message("a", { editId: "other", sendable: false })]);
		expect(d.rows()[0]?.textContent).toContain("Being edited");
		await click(d.button(0, "Send now"));
		expect(change.sendNow).not.toHaveBeenCalled();
		await click(d.button(0, "Edit"));
		expect(change.openEdit.mock.calls).toEqual([["a", "other"]]);
		expect(d.field()?.value).toBe("words of\na");
	});
});
