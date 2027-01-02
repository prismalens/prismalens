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

async function list(
	messages: WaitingMessage[],
	held = false,
	stranded = false,
) {
	const { container } = await renderWithApp(
		<WaitingList
			threadId="t-1"
			messages={messages}
			held={held}
			stranded={stranded}
		/>,
	);
	const rows = () => [...container.querySelectorAll<HTMLElement>("li")];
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
const type = (field: HTMLTextAreaElement | null, text: string) =>
	act(async () => {
		// React hears of a value only when the element's own setter wrote it.
		Object.getOwnPropertyDescriptor(
			HTMLTextAreaElement.prototype,
			"value",
		)?.set?.call(field, text);
		field?.dispatchEvent(new Event("input", { bubbles: true }));
	});
const click = (el: HTMLElement | null) => act(async () => el?.click());

describe("the waiting messages", () => {
	it("say they are on hold only while they are held", async () => {
		const held = await list([message("a")], true);
		expect(held.container.textContent).toContain("On hold");
		const going = await list([message("a")]);
		expect(going.container.textContent).not.toContain("On hold");
		const none = await list([], true);
		expect(none.container.textContent).toBe("");
	});

	it("say they can't go, and offer no Send now, in a thread that can't run again", async () => {
		const t = await list([message("a")], true, true);
		expect(t.container.textContent).toContain("can't go");
		expect(t.container.textContent).not.toContain("On hold");
		expect(t.button(0, "Send now")).toBeNull();
		expect(t.button(0, "Withdraw")).not.toBeNull();
	});

	it("name their sender when that isn't the person", async () => {
		const d = await list([message("a", { from: "Claude Code" }), message("b")]);
		expect(d.rows().map((r) => r.textContent)).toEqual([
			"Claude Code: words of a",
			"words of b",
		]);
	});

	it("can move, except past either end", async () => {
		const d = await list([message("a"), message("b"), message("c")]);
		const off = (name: string) =>
			[0, 1, 2].map((n) => d.button(n, name)?.getAttribute("aria-disabled"));
		expect(off("Move up")).toEqual(["true", null, null]);
		expect(off("Move down")).toEqual([null, null, "true"]);
	});

	it("offer no move when there is only one", async () => {
		const d = await list([message("a")]);
		expect(d.button(0, "Move up")).toBeNull();
		expect(d.button(0, "Move down")).toBeNull();
		expect(d.button(0, "Send now")).not.toBeNull();
	});

	it("can't be changed until they are saved", async () => {
		const d = await list([
			message("a", { messageId: undefined, movable: false }),
		]);
		const off = ["Send now", "Edit", "Withdraw"].map((name) =>
			d.button(0, name)?.getAttribute("aria-disabled"),
		);
		expect(off).toEqual(["true", "true", "true"]);
		await click(d.button(0, "Edit"));
		expect(d.field()).toBeNull();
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
		await pressEscape(false);
		expect(d.field()).toBeNull();
		expect(document.activeElement).toBe(d.rows()[0]);
	});

	it("say why a change was refused, and keep the words typed", async () => {
		change.edit.mockRejectedValue(new Error("The agent has it already."));
		const d = await list([message("a")]);
		await click(d.button(0, "Edit"));
		await type(d.field(), "other words");
		await act(async () => d.container.querySelector("form")?.requestSubmit());
		expect(d.container.querySelector('[role="alert"]')?.textContent).toBe(
			"The agent has it already.",
		);
		expect(d.field()?.value).toBe("other words");
	});

	it("keep an edit that couldn't be cancelled open, and say why", async () => {
		change.cancelEdit.mockRejectedValue(new Error("Couldn't reach it."));
		const d = await list([message("a")]);
		await click(d.button(0, "Edit"));
		await click(
			[...d.container.querySelectorAll("button")].find(
				(b) => b.textContent === "Cancel",
			) ?? null,
		);
		expect(d.field()).not.toBeNull();
		expect(d.container.querySelector('[role="alert"]')?.textContent).toBe(
			"Couldn't reach it.",
		);
	});

	it("leave the focus where the person moved it while a save was under way", async () => {
		const box = document.body.appendChild(document.createElement("input"));
		let saved = () => {};
		change.edit.mockReturnValue(
			new Promise<void>((done) => {
				saved = done;
			}),
		);
		const d = await list([message("a")]);
		await click(d.button(0, "Edit"));
		await act(async () => d.container.querySelector("form")?.requestSubmit());
		box.focus();
		await act(async () => saved());
		expect(d.field()).toBeNull();
		expect(document.activeElement).toBe(box);
		box.remove();
	});

	it("say when one is being edited elsewhere: it can't be sent now, and Edit takes the edit over", async () => {
		const d = await list([message("a", { editId: "other", sendable: false })]);
		expect(d.rows()[0]?.textContent).toContain("Being edited");
		expect(d.button(0, "Send now")?.getAttribute("aria-disabled")).toBe("true");
		await click(d.button(0, "Edit"));
		expect(d.field()?.value).toBe("words of\na");
	});
});
