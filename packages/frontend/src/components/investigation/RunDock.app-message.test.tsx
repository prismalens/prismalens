// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, MessageOrigin } from "@prismalens/contracts";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queuedMessages } from "@/lib/investigation-events";
import { renderWithApp } from "@/test/render";
import { RunDock } from "./RunDock";

const withdrawSpy = vi.fn();

vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useWithdrawQueuedMessage: () => ({ mutate: withdrawSpy, isPending: false }),
	useEditQueuedMessage: () => ({ mutate: vi.fn(), isPending: false }),
	useRestoreQueuedMessage: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useSendQueuedNow: () => ({ mutate: vi.fn(), isPending: false }),
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
}));

beforeEach(() => {
	withdrawSpy.mockClear();
});

async function dock(origin: MessageOrigin) {
	const event = {
		kind: "message_queued",
		runId: "run-1",
		branchId: "main",
		path: [],
		seq: 1,
		ts: "2026-11-12T00:00:01Z",
		messageId: "srv-1",
		text: "check the pool",
		origin,
	} as unknown as CanonicalEvent;
	const { container } = await renderWithApp(
		<RunDock
			asks={[]}
			queued={queuedMessages([event], [])}
			runId="run-1"
			agent="Codex"
		/>,
	);
	const q = <T extends Element>(selector: string) => {
		const found = container.querySelector<T & HTMLElement>(selector);
		if (!found) throw new Error(`nothing matches ${selector}`);
		return found;
	};
	return {
		row: () => q('[data-testid="composer-queued"]'),
		edit: () => q<HTMLButtonElement>('[data-testid="queued-edit"]'),
		withdraw: () => q<HTMLButtonElement>('[data-testid="queued-withdraw"]'),
		field: () =>
			container.querySelector<HTMLInputElement>(
				'input[aria-label="Queued message"]',
			),
	};
}

/** The hint a mouse resting on the button shows, after the app's hover delay. */
async function hintOf(button: HTMLElement) {
	await act(async () => {
		button.dispatchEvent(
			new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
		);
		await new Promise((r) => setTimeout(r, 450));
	});
	return document.querySelector('[role="tooltip"]')?.textContent;
}

const click = (el: HTMLElement) => act(async () => el.click());

describe("a queued message", () => {
	const app: MessageOrigin = { kind: "app", id: "app-1", name: "Claude Code" };

	it("from an app shows the app's name before its words", async () => {
		const d = await dock(app);
		expect(d.row().textContent).toBe("Claude Code: check the pool");
	});

	it("from an app cannot be edited, because the person didn't write it", async () => {
		const d = await dock(app);
		expect(d.edit().getAttribute("aria-disabled")).toBe("true");
		d.edit().focus();
		expect(document.activeElement).toBe(d.edit());
		expect(await hintOf(d.edit())).toBe("Edit: You didn't write this");
		await click(d.edit());
		expect(d.field()).toBeNull();
	});

	it("from an app can be withdrawn", async () => {
		const d = await dock(app);
		await click(d.withdraw());
		expect(withdrawSpy.mock.calls.map((c) => c[0])).toEqual([
			{ id: "run-1", messageId: "srv-1" },
		]);
	});

	it("of the person's own can still be edited", async () => {
		const d = await dock({ kind: "person" });
		expect(d.edit().getAttribute("aria-disabled")).toBeNull();
		expect(await hintOf(d.edit())).toBe("Edit");
		await click(d.edit());
		expect(d.field()?.value).toBe("check the pool");
	});
});
