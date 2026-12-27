// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, forwardRef, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(_props, ref) {
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => {},
			getItemSize: () => 40,
			viewportSize: 800,
		}));
		return null;
	}),
}));

const frame = () =>
	act(async () => {
		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => resolve()),
		);
	});

it.each([
	{ who: "the reader's wheel", wheel: true, follows: false },
	{ who: "no input of the reader's", wheel: false, follows: true },
])(
	"a 60 px move up in an 800 px view after $who leaves new rows following=$follows",
	async ({ wheel, follows }) => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const win: TranscriptWindow = {
			hasBefore: false,
			hasAfter: false,
			edges: { before: "idle", after: "idle" },
			onBefore: () => {},
			onAfter: () => {},
			folded: new Map(),
			onUnfold: async () => {},
			target: null,
			messages: 1,
			onToTail: () => {},
			connection: "idle",
			unsaved: 0,
			lost: 0,
		};
		const render = (rows: string[]) =>
			act(() =>
				root.render(
					<WindowedTranscript
						rows={rows.map((key, i) => ({
							key,
							at: `run:${i + 1}`,
							node: <p>{key}</p>,
						}))}
						win={win}
						live
					/>,
				),
			);
		try {
			render(["Prompt"]);
			const scroller = host.querySelector<HTMLElement>(
				'[data-testid="transcript-scroller"]',
			);
			if (!scroller) throw new Error("Transcript scroller did not render");
			let scrollHeight = 1800;
			let scrollTop = 0;
			Object.defineProperties(scroller, {
				clientHeight: { get: () => 800 },
				scrollHeight: { get: () => scrollHeight },
				scrollTop: {
					get: () => scrollTop,
					set: (top: number) => {
						scrollTop = Math.max(0, Math.min(top, scrollHeight - 800));
					},
				},
			});
			await frame();
			act(() => {
				scroller.scrollTop = scrollHeight;
				scroller.dispatchEvent(new Event("scroll"));
				if (wheel)
					scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -60 }));
				scroller.scrollTop = 940;
				scroller.dispatchEvent(new Event("scroll"));
			});
			expect(scroller.scrollTop).toBe(940);

			scrollHeight += 200;
			render(["Prompt", "Reply"]);
			await frame();
			expect(scroller.scrollTop).toBe(follows ? 1200 : 940);
		} finally {
			act(() => root.unmount());
			host.remove();
		}
	},
);
