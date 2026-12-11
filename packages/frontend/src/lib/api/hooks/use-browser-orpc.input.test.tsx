// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBrowserActions } from "./use-browser-orpc";

const send = vi.hoisted(() => vi.fn());
vi.mock("../orpc-client", () => ({
	client: { browser: { input: send } },
	orpc: { browser: { status: { key: () => [] } } },
}));
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	useMutation: () => ({}),
}));
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
	vi.useRealTimers();
	send.mockReset();
});

async function mount() {
	let actions: ReturnType<typeof useBrowserActions> | undefined;
	function Probe() {
		actions = useBrowserActions("th-1");
		return null;
	}
	const container = document.createElement("div");
	const root = createRoot(container);
	await act(async () => root.render(<Probe />));
	if (!actions) throw new Error("actions missing");
	return {
		actions,
		unmount: async () => {
			await act(async () => root.unmount());
		},
	};
}

it("sends the next queued input at 5000 ms when the first request never settles", async () => {
	vi.useFakeTimers();
	send
		.mockImplementationOnce(() => new Promise(() => {}))
		.mockResolvedValue(undefined);
	const { actions, unmount } = await mount();
	try {
		actions.input("t1", { kind: "text", text: "a" });
		actions.input("t1", { kind: "text", text: "b" });
		await vi.advanceTimersByTimeAsync(4999);
		expect(send.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "a" } }],
		]);
		await vi.advanceTimersByTimeAsync(1);
		expect(send.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "a" } }],
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "b" } }],
		]);
	} finally {
		await unmount();
	}
});

it("merges queued wheels on one tab and keeps a different tab separate", async () => {
	let release: (() => void) | undefined;
	send
		.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		)
		.mockResolvedValue(undefined);
	const { actions, unmount } = await mount();
	try {
		actions.input("t1", { kind: "text", text: "a" });
		actions.input("t1", { kind: "wheel", x: 10, y: 20, dx: 0, dy: 100 });
		actions.input("t1", { kind: "wheel", x: 12, y: 22, dx: 5, dy: 50 });
		actions.input("t2", { kind: "wheel", x: 30, y: 40, dx: 2, dy: 3 });
		expect(send.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "a" } }],
		]);
		if (!release) throw new Error("first input did not start");
		release();
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(send.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "a" } }],
			[
				{
					id: "th-1",
					tab: "t1",
					input: { kind: "wheel", x: 12, y: 22, dx: 5, dy: 150 },
				},
			],
			[
				{
					id: "th-1",
					tab: "t2",
					input: { kind: "wheel", x: 30, y: 40, dx: 2, dy: 3 },
				},
			],
		]);
	} finally {
		await unmount();
	}
});
