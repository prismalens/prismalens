// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// @vitest-environment happy-dom

import { act, forwardRef, type ReactNode, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptRowNode,
	type TranscriptWindow,
	WindowedTranscript,
	wholeWindow,
} from "./WindowedTranscript";

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(
		{ children }: { children: ReactNode },
		ref,
	) {
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => {},
			getItemSize: () => 100,
			// Each row is 100 px.
			getItemOffset: (i: number) => i * 100,
			findItemIndex: () => 0,
			scrollOffset: 0,
			viewportSize: 600,
		}));
		return <ol>{children}</ol>;
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const row = (key: string): TranscriptRowNode => ({
	key,
	at: key.startsWith("pending") ? null : key,
	node: <li>{key}</li>,
});

const frame = () =>
	act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

it("keeps the sent message near the top as the reply grows, and takes the reader back to it", async () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	let rows = [row("b:1"), row("b:2")];
	const render = (sent: TranscriptWindow["sent"]) => {
		const win: TranscriptWindow = { ...wholeWindow(1), sent };
		return act(async () =>
			root.render(<WindowedTranscript rows={rows} win={win} live />),
		);
	};
	await render(null);
	const scroller = host.querySelector<HTMLElement>(
		'[data-testid="transcript-scroller"]',
	);
	const room = host.querySelector<HTMLElement>(
		'[data-testid="transcript-room"]',
	);
	if (!scroller || !room) throw new Error("no transcript");
	let top = 1000;
	Object.defineProperties(scroller, {
		clientHeight: { value: 600 },
		scrollHeight: { get: () => 2000 },
		scrollTop: {
			get: () => top,
			set: (v: number) => {
				top = Math.min(v, 1400);
			},
		},
	});
	Object.defineProperty(room, "offsetTop", { get: () => rows.length * 100 });
	const down = () => host.querySelector('[data-testid="transcript-to-end"]');
	await frame();
	expect(room.style.height).toBe("0px");
	// The reader scrolls up, so the way down shows.
	await act(async () => {
		scroller.dispatchEvent(new Event("scroll"));
		scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -200 }));
		top = 100;
		scroller.dispatchEvent(new Event("scroll"));
	});
	expect(down()).not.toBeNull();

	rows = [...rows, row("pending-1")];
	await render({ id: "1", row: "pending-1" });
	await frame();
	expect(down()).toBeNull();
	// 600 of view, less the 100 px row and the 8 px above it.
	expect(room.style.height).toBe("492px");

	// The record takes it under another key, and the reply follows.
	rows = [...rows.slice(0, 2), row("main-3"), row("b:4"), row("b:5")];
	await render({ id: "1", row: "main-3" });
	await frame();
	expect(room.style.height).toBe("292px");
	await act(async () => root.unmount());
	host.remove();
});
