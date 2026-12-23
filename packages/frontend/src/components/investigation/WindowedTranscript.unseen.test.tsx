// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, forwardRef, type ReactNode, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
	type TranscriptWindow,
	WindowedTranscript,
} from "./WindowedTranscript";

vi.mock("virtua", () => ({
	Virtualizer: forwardRef(function VirtualizerProbe(
		{ children }: { children: ReactNode },
		ref,
	) {
		useImperativeHandle(ref, () => ({
			scrollToIndex: () => {},
			findItemIndex: () => 0,
			getItemOffset: () => 0,
			getItemSize: () => 40,
			scrollOffset: 0,
			viewportSize: 800,
		}));
		return <ol>{children}</ol>;
	}),
}));

it.each([
	["between two rows", "run:2", ["First", "2 new Third"]],
	["on a row", "run:3", ["First", "2 new Third"]],
	["past the last row", "run:4", ["First", "Third"]],
])("draws the unseen line for a key %s", (_case, key, drawn) => {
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
		messages: 2,
		onToTail: () => {},
		connection: "idle",
		unsaved: 0,
		lost: 0,
		divider: { key, label: "2 new " },
	};
	act(() =>
		root.render(
			<WindowedTranscript
				rows={[
					{ key: "a", at: "run:1", node: <li>First</li> },
					{ key: "b", at: "run:3", node: <li>Third</li> },
				]}
				win={win}
				live={false}
			/>,
		),
	);
	expect(
		Array.from(host.querySelectorAll("[data-row]"), (r) => r.textContent),
	).toEqual(drawn);
	expect(host.querySelectorAll('[data-testid="unseen-divider"]')).toHaveLength(
		key === "run:4" ? 0 : 1,
	);
	act(() => root.unmount());
	host.remove();
});
