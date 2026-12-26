// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { act, forwardRef, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

const virtualizer = vi.hoisted(() => ({
	onScroll: (_offset: number) => {},
	onScrollEnd: () => {},
	jump: () => {},
}));

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(
		{
			onScroll,
			onScrollEnd,
		}: { onScroll: (offset: number) => void; onScrollEnd: () => void },
		ref,
	) {
		virtualizer.onScroll = onScroll;
		virtualizer.onScrollEnd = onScrollEnd;
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => virtualizer.jump(),
			getItemSize: () => 40,
			viewportSize: 800,
		}));
		return null;
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it.each([
	{
		viewport: 400,
		distance: 100,
		follows: true,
		badge: null,
		nativeFirst: true,
	},
	{
		viewport: 400,
		distance: 101,
		follows: false,
		badge: "New messages",
		nativeFirst: true,
	},
	{
		viewport: 800,
		distance: 200,
		follows: true,
		badge: null,
		nativeFirst: true,
	},
	{
		viewport: 800,
		distance: 201,
		follows: false,
		badge: "New messages",
		nativeFirst: true,
	},
	{
		viewport: 800,
		distance: 201,
		follows: false,
		badge: "New messages",
		nativeFirst: false,
	},
	{
		viewport: 250,
		distance: 90,
		follows: false,
		badge: "New messages",
		nativeFirst: true,
		transition: "dock-close",
	},
	{
		viewport: 400,
		distance: 200,
		follows: true,
		badge: null,
		nativeFirst: true,
		transition: "page-return",
	},
	{
		viewport: 400,
		distance: 200,
		follows: false,
		badge: "New messages",
		nativeFirst: true,
		transition: "message-jump",
	},
	{
		viewport: 400,
		distance: 200,
		follows: true,
		badge: null,
		nativeFirst: true,
		transition: "message-jump-scroll",
	},
])(
	"a $viewport px viewport at $distance px from the end shows $badge after $transition with native scroll first=$nativeFirst",
	async ({ viewport, distance, follows, badge, nativeFirst, transition }) => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const onFollow = vi.fn();
		const onToTail = vi.fn();
		const win: TranscriptWindow = {
			hasBefore: false,
			hasAfter: false,
			trimmed: false,
			edges: { before: "idle", after: "idle" },
			onBefore: vi.fn(),
			onAfter: vi.fn(),
			folded: new Map(),
			onUnfold: vi.fn(),
			target: null,
			earlier: 0,
			messages: 1,
			onToTail,
			onFollow,
			connection: "idle",
			unsaved: 0,
			lost: 0,
		};
		const render = (
			messages: number,
			hasAfter = false,
			target: TranscriptWindow["target"] = null,
		) =>
			act(() =>
				root.render(
					<WindowedTranscript
						rows={["Prompt", "Reply"].slice(0, messages).map((text) => ({
							key: text,
							at: text === "Prompt" ? "run:1" : "run:2",
							node: <p>{text}</p>,
						}))}
						win={{ ...win, messages, hasAfter, target }}
						live
					/>,
				),
			);

		try {
			render(1);
			const scroller = host.querySelector<HTMLElement>(
				'[data-testid="transcript-scroller"]',
			);
			if (!scroller) throw new Error("Transcript scroller did not render");
			let scrollHeight = 1800;
			let viewportHeight = viewport;
			let scrollTop = 0;
			Object.defineProperties(scroller, {
				clientHeight: { get: () => viewportHeight },
				scrollHeight: { get: () => scrollHeight },
				scrollTop: {
					get: () => scrollTop,
					set: (top: number) => {
						scrollTop = Math.max(
							0,
							Math.min(top, scrollHeight - viewportHeight),
						);
					},
				},
			});

			let readerTop = scrollHeight - viewport - distance;
			act(() => {
				scroller.scrollTop = scrollHeight;
				scroller.dispatchEvent(new Event("scroll"));
				scroller.scrollTop = readerTop;
				if (!nativeFirst) virtualizer.onScroll(readerTop);
				scroller.dispatchEvent(new Event("scroll"));
				if (nativeFirst) virtualizer.onScroll(readerTop);
			});

			if (transition === "dock-close") {
				viewportHeight = 400;
				scroller.scrollTop = readerTop;
				readerTop = scroller.scrollTop;
				scrollHeight += 70;
				act(() => scroller.dispatchEvent(new Event("scroll")));
			} else if (transition === "page-return") {
				render(1, true);
				act(() => {
					scroller.scrollTop = scrollHeight - viewport - 80;
					scroller.dispatchEvent(new Event("scroll"));
				});
				scrollHeight -= 36;
				render(1);
				await act(async () => {
					await new Promise<void>((resolve) =>
						requestAnimationFrame(() => resolve()),
					);
				});
				scrollHeight += 100;
			} else if (
				transition === "message-jump" ||
				transition === "message-jump-scroll"
			) {
				readerTop = scrollHeight - viewport - 80;
				virtualizer.jump = () => {
					scroller.scrollTop = readerTop;
					scroller.dispatchEvent(new Event("scroll"));
				};
				render(1, false, { key: "run:1", nonce: 1, hold: true });
				act(() => {
					virtualizer.onScrollEnd();
					scrollHeight += 40;
					readerTop += 40;
					scroller.scrollTop = readerTop;
					scroller.dispatchEvent(new Event("scroll"));
					if (transition === "message-jump-scroll") {
						scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: 20 }));
						scroller.scrollTop += 20;
						scroller.dispatchEvent(new Event("scroll"));
					}
				});
				scrollHeight += 100;
			} else {
				scrollHeight += 100;
			}
			render(2);
			const newest = host.querySelector<HTMLButtonElement>(
				'[data-testid="transcript-new"]',
			);
			expect(newest?.textContent ?? null).toBe(badge);
			expect(onFollow.mock.calls).toEqual(
				transition === "page-return" || transition === "message-jump-scroll"
					? [[false], [true]]
					: follows
						? []
						: [[false]],
			);
			expect(
				host.querySelector('[data-testid="transcript-to-end"]'),
			).toBeNull();

			await act(async () => {
				await new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			});
			expect(scroller.scrollTop).toBe(
				follows ? scrollHeight - viewportHeight : readerTop,
			);

			act(() => {
				newest?.focus();
				newest?.click();
			});
			expect(onToTail).toHaveBeenCalledTimes(follows ? 0 : 1);
			expect(document.activeElement).toBe(follows ? document.body : scroller);
		} finally {
			virtualizer.jump = () => {};
			act(() => root.unmount());
			host.remove();
		}
	},
);

it("names what waits on the button back to the end", () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const win: TranscriptWindow = {
		hasBefore: false,
		hasAfter: true,
		trimmed: false,
		edges: { before: "idle", after: "idle" },
		onBefore: vi.fn(),
		onAfter: vi.fn(),
		folded: new Map(),
		onUnfold: vi.fn(),
		target: null,
		earlier: 0,
		messages: 1,
		onToTail: vi.fn(),
		onFollow: vi.fn(),
		connection: "idle",
		unsaved: 0,
		lost: 0,
	};
	try {
		act(() =>
			root.render(
				<WindowedTranscript
					rows={[{ key: "a", at: "run:1", node: <p>Prompt</p> }]}
					win={win}
					live
					waits="Stopped, 2 messages wait"
				/>,
			),
		);

		expect(
			host.querySelector('[data-testid="transcript-to-end"]')?.textContent,
		).toBe("Stopped, 2 messages wait");
	} finally {
		act(() => root.unmount());
		host.remove();
	}
});

it.each<["pointerdown" | "keydown", string, boolean]>([
	["pointerdown", "tail", true],
	["keydown", "tail", true],
	["pointerdown", "conversation", false],
	["keydown", "conversation", false],
])(
	"a %s in the %s, then the page shrinking, keeps following: %s",
	async (type, place, follows) => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const onFollow = vi.fn();
		const win: TranscriptWindow = {
			hasBefore: false,
			hasAfter: false,
			trimmed: false,
			edges: { before: "idle", after: "idle" },
			onBefore: vi.fn(),
			onAfter: vi.fn(),
			folded: new Map(),
			onUnfold: vi.fn(),
			target: null,
			earlier: 0,
			messages: 1,
			onToTail: vi.fn(),
			onFollow,
			connection: "idle",
			unsaved: 0,
			lost: 0,
		};
		try {
			act(() =>
				root.render(
					<WindowedTranscript
						rows={[{ key: "a", at: "run:1", node: <p>row</p> }]}
						win={win}
						live
						tail={
							<li>
								<button type="button" data-testid="tail">
									waits
								</button>
							</li>
						}
					/>,
				),
			);
			const scroller = host.querySelector<HTMLElement>(
				'[data-testid="transcript-scroller"]',
			);
			// The rows are not drawn here, so a press in the conversation is one on the view itself.
			const pressed =
				place === "tail"
					? host.querySelector('[data-testid="tail"]')
					: scroller;
			if (!scroller || !pressed) throw new Error("not drawn");
			let scrollHeight = 1800;
			let scrollTop = 0;
			Object.defineProperties(scroller, {
				clientHeight: { get: () => 400 },
				scrollHeight: { get: () => scrollHeight },
				scrollTop: {
					get: () => scrollTop,
					set: (top: number) => {
						scrollTop = Math.max(0, Math.min(top, scrollHeight - 400));
					},
				},
			});
			const scrolled = () =>
				act(() => {
					scroller.dispatchEvent(new Event("scroll"));
					virtualizer.onScroll(scrollTop);
				});
			act(() => {
				scroller.scrollTop = scrollHeight;
			});
			scrolled();

			act(() => {
				pressed.dispatchEvent(
					type === "keydown"
						? new KeyboardEvent(type, { key: "Enter", bubbles: true })
						: new PointerEvent(type, { bubbles: true }),
				);
				// What was pressed shrinks, which pulls the view up, and a new step lands below it.
				scrollHeight = 1400;
				scroller.scrollTop = scrollTop;
				scrollHeight = 1450;
			});
			scrolled();

			expect(onFollow.mock.calls).toEqual(follows ? [] : [[false]]);
		} finally {
			act(() => root.unmount());
			host.remove();
		}
	},
);
