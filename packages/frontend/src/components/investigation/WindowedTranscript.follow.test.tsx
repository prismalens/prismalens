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
}));

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(
		{ onScroll }: { onScroll: (offset: number) => void },
		ref,
	) {
		virtualizer.onScroll = onScroll;
		useImperativeHandle(ref, () => ({}));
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
		badge: "1 new",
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
		badge: "1 new",
		nativeFirst: true,
	},
	{
		viewport: 800,
		distance: 201,
		follows: false,
		badge: "1 new",
		nativeFirst: false,
	},
])(
	"a $viewport px viewport at $distance px from the end shows $badge on the new message render with native scroll first=$nativeFirst",
	async ({ viewport, distance, follows, badge, nativeFirst }) => {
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
			change: "replace",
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
		const render = (messages: number) =>
			act(() =>
				root.render(
					<WindowedTranscript
						rows={["Prompt", "Reply"].slice(0, messages).map((text) => ({
							key: text,
							at: null,
							node: <p>{text}</p>,
						}))}
						win={{ ...win, messages }}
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
			let scrollTop = 0;
			Object.defineProperties(scroller, {
				clientHeight: { value: viewport },
				scrollHeight: { get: () => scrollHeight },
				scrollTop: {
					get: () => scrollTop,
					set: (top: number) => {
						scrollTop = Math.max(0, Math.min(top, scrollHeight - viewport));
					},
				},
			});

			const readerTop = scrollHeight - viewport - distance;
			act(() => {
				scroller.scrollTop = scrollHeight;
				scroller.dispatchEvent(new Event("scroll"));
				scroller.scrollTop = readerTop;
				if (!nativeFirst) virtualizer.onScroll(readerTop);
				scroller.dispatchEvent(new Event("scroll"));
				if (nativeFirst) virtualizer.onScroll(readerTop);
			});

			scrollHeight += 100;
			render(2);
			const newest = host.querySelector<HTMLButtonElement>(
				'[data-testid="transcript-new"]',
			);
			expect(newest?.textContent ?? null).toBe(badge);
			expect(onFollow.mock.calls).toEqual(follows ? [] : [[false]]);
			expect(
				host.querySelector('[data-testid="transcript-to-end"]'),
			).toBeNull();

			await act(async () => {
				await new Promise<void>((resolve) =>
					requestAnimationFrame(() => resolve()),
				);
			});
			expect(scroller.scrollTop).toBe(
				follows ? scrollHeight - viewport : readerTop,
			);

			act(() => newest?.click());
			expect(onToTail).toHaveBeenCalledTimes(follows ? 0 : 1);
		} finally {
			act(() => root.unmount());
			host.remove();
		}
	},
);
