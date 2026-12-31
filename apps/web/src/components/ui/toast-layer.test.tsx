// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
	showAttentionToast,
	useAttentionToastOwner,
} from "@/lib/attention/attention-toasts";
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
	await act(async () => toaster.dismiss());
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

	it.each([
		[
			"the page is hidden",
			() => {
				vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
				document.dispatchEvent(new Event("visibilitychange"));
			},
			() => {
				vi.restoreAllMocks();
				document.dispatchEvent(new Event("visibilitychange"));
			},
		],
		[
			"the window is behind another",
			() => void window.dispatchEvent(new Event("blur")),
			() => void window.dispatchEvent(new Event("focus")),
		],
	])(
		"stops a notice's time while %s, and goes on with what was left",
		async (_, leave, back) => {
			await raise({ title: "Copied" });
			await pass(3_000);
			await act(async () => leave());
			await pass(60_000);
			expect(up()).toEqual(["Copied"]);
			await act(async () => back());
			await pass(900);
			expect(up()).toEqual(["Copied"]);
			await pass(200);
			expect(up()).toEqual([]);
		},
	);

	it("stops a notice's time while the keyboard is in it, and closing it there gives focus back", async () => {
		const field = document.querySelector(
			'[data-testid="field"]',
		) as HTMLElement;
		field.focus();
		await raise({ title: "Copied" });
		await key(field, "F8");
		await pass(60_000);
		expect(up()).toEqual(["Copied"]);
		const close = drawn()[0]?.querySelector(
			'[data-slot="toast-close"]',
		) as HTMLElement;
		await act(async () => close.focus());
		await act(async () => close.click());
		expect(up()).toEqual([]);
		expect(document.activeElement).toBe(field);
	});

	it("takes no focus when it appears", async () => {
		const field = document.querySelector(
			'[data-testid="field"]',
		) as HTMLElement;
		field.focus();
		await raise({ title: "Not copied", variant: "destructive" });
		expect(titles()).toEqual(["Not copied"]);
		expect(document.activeElement).toBe(field);
	});

	it("keeps an open dialog open when a notice's button is pressed over it", async () => {
		const onOpenChange = vi.fn();
		await act(async () =>
			root.render(
				<>
					<Dialog open onOpenChange={onOpenChange}>
						<DialogContent aria-describedby={undefined}>
							<DialogTitle>Rename</DialogTitle>
						</DialogContent>
					</Dialog>
					<ToastLayer />
				</>,
			),
		);
		await pass(100);
		const undo = vi.fn();
		await raise({
			title: "Archived",
			action: { label: "Undo", testId: "undo", onClick: undo },
		});
		const button = document.querySelector(
			'[data-testid="undo"]',
		) as HTMLElement;
		const press = (target: Element) =>
			act(async () => {
				for (const type of ["pointerdown", "pointerup"])
					target.dispatchEvent(
						new PointerEvent(type, { bubbles: true, cancelable: true }),
					);
				target.dispatchEvent(
					new MouseEvent("click", { bubbles: true, cancelable: true }),
				);
			});
		await press(button);
		await pass(100);
		expect([undo.mock.calls.length, onOpenChange.mock.calls]).toEqual([1, []]);
		// The same press anywhere else does close it, so the check above can fail.
		await press(document.body);
		await pass(100);
		expect(onOpenChange.mock.calls).toEqual([[false]]);
	});

	it("opens another thread from its toast, which stays past any time and beside a notice", async () => {
		const open = vi.fn();
		function Owner() {
			const show = useAttentionToastOwner(open);
			useLayoutEffect(
				() =>
					show({
						id: "e1",
						title: "Needs you",
						body: "Open thread",
						threadId: "t1",
						tone: "neutral",
					}),
				[show],
			);
			return null;
		}
		await act(async () =>
			root.render(
				<>
					<ToastLayer />
					<Owner />
				</>,
			),
		);
		await raise({ title: "Copied" });
		expect(up()).toEqual(["Copied", "Needs you"]);
		await pass(60_000);
		expect(up()).toEqual(["Needs you"]);
		const button = document.querySelector(
			'[data-testid="attention-toast"] button',
		) as HTMLElement;
		expect(button.getAttribute("aria-label")).toBe("Open thread. Needs you");
		await act(async () => button.click());
		expect([up(), open.mock.calls]).toEqual([[], [["t1", "e1"]]]);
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

	it("keeps its button's words on the button alone once they were spoken", async () => {
		await raise({
			title: "Not copied",
			description: "Save it instead.",
			action: { label: "Save as a file", onClick: () => {} },
		});
		await pass(500);
		expect(document.querySelector('[aria-live="assertive"]')?.textContent).toBe(
			"Not copied. Save it instead. Save as a file",
		);
		await pass(600);
		const texts = document.createTreeWalker(
			drawn()[0] as Element,
			NodeFilter.SHOW_TEXT,
		);
		const read: [boolean, string][] = [];
		while (texts.nextNode()) {
			const node = texts.currentNode as Text;
			read.push([!!node.parentElement?.closest("button"), node.data]);
		}
		expect(read).toEqual([
			[false, "Not copied"],
			[false, "Save it instead."],
			[true, "Save as a file"],
		]);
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
