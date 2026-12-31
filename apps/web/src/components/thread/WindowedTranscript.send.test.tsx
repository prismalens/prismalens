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

const row = (key: string, sent = false): TranscriptRowNode => ({
	key,
	at: key.startsWith("pending") ? null : key,
	sent,
	node: <li>{key}</li>,
});

const frame = () =>
	act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

it("makes room under a sent message, takes it back as the reply grows, and hides the way down", async () => {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	let rows = [row("b:1", true), row("b:2")];
	const render = (sent: string | null) => {
		const win: TranscriptWindow = { ...wholeWindow(1), sent };
		return act(async () =>
			root.render(<WindowedTranscript rows={rows} win={win} live />),
		);
	};
	await render(null);
	const scroller = host.querySelector('[data-testid="transcript-scroller"]');
	const room = host.querySelector<HTMLElement>(
		'[data-testid="transcript-room"]',
	);
	if (!scroller || !room) throw new Error("no transcript");
	Object.defineProperty(scroller, "clientHeight", { value: 600 });
	Object.defineProperty(room, "offsetTop", { get: () => rows.length * 100 });
	await frame();
	expect(room.style.height).toBe("0px");

	rows = [...rows, row("pending-1", true)];
	await render("1");
	await frame();
	// 600 of view, less the 100 px row and the 8 px above it.
	expect(room.style.height).toBe("492px");

	rows = [...rows, row("b:4"), row("b:5")];
	await render("1");
	await frame();
	expect(room.style.height).toBe("292px");
	expect(host.querySelector('[data-testid="transcript-to-end"]')).toBeNull();
	await act(async () => root.unmount());
	host.remove();
});
