// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, MessageOrigin } from "@prismalens/wire";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { queuedMessages } from "@/lib/thread-events";
import { renderWithApp } from "@/test/render";
import { previews } from "@/test/tool-clients";
import { waitForUi } from "@/test/wait-for-ui";
import { WaitingList } from "./WaitingList";

vi.mock("@tanstack/react-router", async (real) => ({
	...(await real<object>()),
	Link: ({
		children,
		to,
		search,
		"data-testid": testId,
	}: {
		children: React.ReactNode;
		to: string;
		search?: Record<string, string>;
		"data-testid"?: string;
	}) => (
		<a
			href={search ? `${to}?${new URLSearchParams(search)}` : to}
			data-testid={testId}
		>
			{children}
		</a>
	),
}));

const withdrawSpy = vi.fn();

vi.mock("@/lib/api/hooks/use-thread-runs-orpc", () => ({
	useWithdrawQueuedMessage: () => ({ mutate: withdrawSpy, isPending: false }),
	useEditQueuedMessage: () => ({ mutate: vi.fn(), isPending: false }),
	useRestoreQueuedMessage: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useSendQueuedNow: () => ({ mutate: vi.fn(), isPending: false }),
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
}));

beforeEach(() => {
	withdrawSpy.mockClear();
});

async function dock(origin: MessageOrigin, on = false) {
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
	const start = vi.fn();
	const editing = {
		open: null,
		placeOf: () => null,
		start,
		cancel: vi.fn(),
		changed: vi.fn(),
		save: vi.fn(),
		removed: vi.fn(),
		pending: false,
	};
	const { container, calls, queryClient } = await renderWithApp(
		<WaitingList
			editing={editing}
			queued={queuedMessages([event], [])}
			runId="run-1"
		/>,
		{ api: { "previews.list": previews(on) } },
	);
	const q = <T extends Element>(selector: string) => {
		const found = container.querySelector<T & HTMLElement>(selector);
		if (!found) throw new Error(`nothing matches ${selector}`);
		return found;
	};
	return {
		start,
		calls,
		queryClient,
		row: () => q('[data-testid="waiting-row"]'),
		has: (id: string) => !!container.querySelector(`[data-testid="${id}"]`),
		edit: () => q<HTMLButtonElement>('[data-testid="queued-edit"]'),
		withdraw: () => q<HTMLButtonElement>('[data-testid="queued-remove"]'),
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

	it("from an app stands under the app's name, never in the person's bubble", async () => {
		const d = await dock(app);
		expect(d.row().textContent).toContain("Claude Code");
		expect(d.row().querySelector("p")?.textContent).toBe("check the pool");
		expect(d.has("waiting-text")).toBe(false);
	});

	it.each([
		["links to the app while the preview is on", true, ["/settings?tab=apps&app=app-1"]],
		["is plain text while the preview is off", false, []],
	])("from an app: its name %s", async (_, on, links) => {
		const d = await dock(app, on);
		await waitForUi(() => {
			expect(d.calls).toContain("previews.list");
			expect(d.queryClient.isFetching()).toBe(0);
		});
		expect(
			[...d.row().querySelectorAll("a")].map((a) => a.getAttribute("href")),
		).toEqual(links);
		expect(d.row().textContent).toContain("Claude Code");
	});

	it("from an app cannot be edited, because the person didn't write it", async () => {
		const d = await dock(app);
		expect(d.edit().getAttribute("aria-disabled")).toBe("true");
		d.edit().focus();
		expect(document.activeElement).toBe(d.edit());
		expect(await hintOf(d.edit())).toBe("Edit: You didn't write this");
		await click(d.edit());
		expect(d.start).not.toHaveBeenCalled();
	});

	it("from an app can be removed", async () => {
		const d = await dock(app);
		await click(d.withdraw());
		expect(withdrawSpy.mock.calls.map((c) => c[0])).toEqual([
			{ id: "run-1", messageId: "srv-1" },
		]);
	});

	it("of the person's own is handed to the message box by Edit", async () => {
		const d = await dock({ kind: "person" });
		expect(d.edit().getAttribute("aria-label")).toBe("Edit");
		await click(d.edit());
		expect(d.start.mock.calls.map((c) => c[0].messageId)).toEqual(["srv-1"]);
	});
});
