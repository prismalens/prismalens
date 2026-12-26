// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** How a row of the long transcript stands among the others. */
import { act, forwardRef, type ReactNode, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptRowNode,
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

const virtualizer = vi.hoisted(() => ({ onScroll: (_offset: number) => {} }));

// The list here draws every row, measured or not.
vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(
		{
			onScroll,
			children,
		}: { onScroll: (offset: number) => void; children: ReactNode },
		ref,
	) {
		virtualizer.onScroll = onScroll;
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => {},
			getItemSize: () => 40,
			viewportSize: 800,
		}));
		return <>{children}</>;
	}),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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
	onFollow: vi.fn(),
	connection: "idle",
	unsaved: 0,
	lost: 0,
};

const row = (
	key: string,
	over: Partial<TranscriptRowNode> = {},
): TranscriptRowNode => ({
	key,
	at: `run:${key}`,
	node: <p>{key}</p>,
	...over,
});

function draw(rows: TranscriptRowNode[]) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	act(() => root.render(<WindowedTranscript rows={rows} win={win} live />));
	const has = (name: string) =>
		rows.map(
			(r) =>
				host.querySelector(`[data-row="${r.key}"]`)?.classList.contains(name) ??
				null,
		);
	const done = () => {
		act(() => root.unmount());
		host.remove();
	};
	return { host, has, done };
}

it("keeps a message's full distance after a line of work, and pulls other rows up", () => {
	const d = draw([
		row("1", { work: true }),
		row("2", { message: true }),
		row("3", { work: true }),
		row("4"),
	]);
	try {
		expect(d.has("-mt-2")).toEqual([false, false, false, true]);
	} finally {
		d.done();
	}
});

it("shows a message among the last three before it is measured, only while following", () => {
	const d = draw([
		row("1", { message: true }),
		row("2", { message: true }),
		row("3"),
		row("4", { message: true }),
	]);
	try {
		expect(d.has("visible")).toEqual([false, true, false, true]);

		const scroller = d.host.querySelector<HTMLElement>(
			'[data-testid="transcript-scroller"]',
		);
		if (!scroller) throw new Error("no scroller");
		let scrollTop = 1400;
		Object.defineProperties(scroller, {
			clientHeight: { get: () => 400 },
			scrollHeight: { get: () => 1800 },
			scrollTop: {
				get: () => scrollTop,
				set: (top: number) => {
					scrollTop = top;
				},
			},
		});
		const scrolled = () =>
			act(() => {
				scroller.dispatchEvent(new Event("scroll"));
				virtualizer.onScroll(scrollTop);
			});
		scrolled();
		act(() => {
			scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -900 }));
			scrollTop = 500;
		});
		scrolled();

		expect(d.has("visible")).toEqual([false, false, false, false]);
	} finally {
		d.done();
	}
});
