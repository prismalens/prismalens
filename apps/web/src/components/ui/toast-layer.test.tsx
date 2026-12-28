// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showAttentionToast } from "@/lib/attention/attention-toasts";
import { toast, toaster } from "@/lib/toast";
import { ToastLayer } from "./toast-layer";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

beforeEach(async () => {
	vi.useFakeTimers();
	host = document.body.appendChild(document.createElement("div"));
	root = createRoot(host);
	await act(async () =>
		root.render(
			<>
				<input data-testid="field" />
				<ToastLayer />
			</>,
		),
	);
});
afterEach(async () => {
	toaster.dismiss();
	await act(async () => root.unmount());
	host.remove();
	vi.useRealTimers();
});

const drawn = () => [
	...document.querySelectorAll<HTMLElement>('[data-float="toast"]'),
];
const titles = () =>
	drawn().map(
		(t) => t.querySelector('[data-slot="toast-title"]')?.textContent ?? "",
	);
const raise = (t: Parameters<typeof toast>[0]) => act(async () => toast(t));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** What is still up, a toast that is fading out aside. */
const up = () => toaster.toasts().map((t) => t.title);
const key = (target: EventTarget, name: string) =>
	act(async () => {
		target.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: name,
				code: name,
				bubbles: true,
				cancelable: true,
			}),
		);
	});

describe("the toast layer", () => {
	it("shows a toast raised after its render and before it follows the queue", async () => {
		function Raiser() {
			useLayoutEffect(() => {
				toast({ title: "Raised in the gap" });
			}, []);
			return null;
		}
		await act(async () => root.render(null));
		await act(async () =>
			root.render(
				<>
					<ToastLayer />
					<Raiser />
				</>,
			),
		);
		expect(titles()).toEqual(["Raised in the gap"]);
	});

	it("draws a newer notice in place of the one before it at once, and only the one that closes on its own says so", async () => {
		const closed: string[] = [];
		await raise({ title: "First", onClosed: () => closed.push("First") });
		await raise({ title: "Second", onClosed: () => closed.push("Second") });
		expect([titles(), closed]).toEqual([["Second"], []]);
		await pass(4_000);
		expect([up(), closed]).toEqual([[], ["Second"]]);
	});

	it.each([
		["4 s", { title: "Copied" }, 4_000],
		[
			"8 s with a button",
			{ title: "Archived", action: { label: "Undo", onClick: () => {} } },
			8_000,
		],
	])("keeps a notice up for %s", async (_, notice, ms) => {
		await raise(notice);
		await pass(ms - 100);
		expect(up()).toEqual([notice.title]);
		await pass(200);
		expect(up()).toEqual([]);
	});

	it("stops a notice's time while the pointer is on it, and goes on with what was left", async () => {
		await raise({ title: "Copied" });
		await pass(3_000);
		const region = document.querySelector('[role="region"]') as HTMLElement;
		await act(
			async () => void region.dispatchEvent(new PointerEvent("pointerenter")),
		);
		await pass(60_000);
		expect(up()).toEqual(["Copied"]);
		await act(
			async () => void region.dispatchEvent(new PointerEvent("pointerleave")),
		);
		await pass(900);
		expect(up()).toEqual(["Copied"]);
		await pass(200);
		expect(up()).toEqual([]);
	});

	it("moves focus to the notice with F8 and back with F8, and Escape closes it from anywhere on the page", async () => {
		const field = document.querySelector(
			'[data-testid="field"]',
		) as HTMLElement;
		field.focus();
		await raise({ title: "Failed", duration: Number.POSITIVE_INFINITY });
		await key(field, "F8");
		expect(document.activeElement).toBe(drawn()[0]);
		await key(document.activeElement as Element, "F8");
		expect(document.activeElement).toBe(field);
		await key(field, "Escape");
		expect(up()).toEqual([]);
		expect(document.activeElement).toBe(field);
	});

	it("runs a notice's button once and closes the notice without waiting for the work", async () => {
		const undo = vi.fn(() => new Promise<void>(() => {}));
		await raise({
			title: "Archived",
			action: { label: "Undo", testId: "undo", onClick: undo },
		});
		const button = document.querySelector(
			'[data-testid="undo"]',
		) as HTMLElement;
		await act(async () => button.click());
		expect(undo).toHaveBeenCalledTimes(1);
		expect(up()).toEqual([]);
	});

	it("says the notice with its button's words, and another thread's event after it, politely", async () => {
		await raise({
			title: "Turn undone",
			action: { label: "Redo", says: "Redo the changes", onClick: () => {} },
		});
		await act(async () =>
			showAttentionToast({
				id: "e1",
				title: "Needs you",
				body: "Open thread",
				threadId: "t1",
				tone: "neutral",
			}),
		);
		await pass(500);
		const heard = (live: string) =>
			[...document.querySelectorAll(`[aria-live="${live}"]`)]
				.map((el) => el.textContent)
				.join("");
		expect([heard("assertive"), heard("polite")]).toEqual([
			"Turn undone. Redo the changes",
			"Needs you. Open thread",
		]);
	});
});
