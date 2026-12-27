// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useBrowserActions } from "./use-browser-orpc";

const send = vi.hoisted(() => vi.fn());
const control = vi.hoisted(() => vi.fn());
vi.mock("../live-refresh", () => ({ useLiveRefreshInterval: () => false }));
vi.mock("../orpc-client", () => ({
	client: { browser: { input: send, control } },
	orpc: { browser: { status: { key: () => [] } } },
}));
vi.mock("@tanstack/react-query", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-query")>()),
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
	useMutation: (options: {
		mutationFn: (value: never) => Promise<unknown>;
		onSuccess?: (...args: never[]) => void;
	}) => ({
		mutateAsync: async (value: never) => {
			const result = await options.mutationFn(value);
			options.onSuccess?.(result as never, value);
			return result;
		},
	}),
}));
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
	vi.useRealTimers();
	send.mockReset();
	control.mockReset();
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
		actions.input("t1", { kind: "wheel", x: 10, y: 20, dx: 5, dy: 50 });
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
					input: { kind: "wheel", x: 10, y: 20, dx: 5, dy: 150 },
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

async function heldInput() {
	let release: () => void = () => {
		throw new Error("first input did not start");
	};
	send
		.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		)
		.mockResolvedValue(undefined);
	const mounted = await mount();
	mounted.actions.input("t1", { kind: "text", text: "a" });
	return { ...mounted, release: () => release() };
}
async function drain() {
	await act(async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
	});
}
it("sends queued wheels at different locations separately", async () => {
	const { actions, unmount, release } = await heldInput();
	try {
		actions.input("t1", { kind: "wheel", x: 10, y: 20, dx: 0, dy: 100 });
		actions.input("t1", { kind: "wheel", x: 300, y: 400, dx: 0, dy: 50 });
		release();
		await drain();
		expect(send.mock.calls.slice(1)).toEqual([
			[
				{
					id: "th-1",
					tab: "t1",
					input: { kind: "wheel", x: 10, y: 20, dx: 0, dy: 100 },
				},
			],
			[
				{
					id: "th-1",
					tab: "t1",
					input: { kind: "wheel", x: 300, y: 400, dx: 0, dy: 50 },
				},
			],
		]);
	} finally {
		await unmount();
	}
});
it("keeps merged wheel deltas within the contract and preserves the total", async () => {
	const { actions, unmount, release } = await heldInput();
	try {
		for (let i = 0; i < 101; i++)
			actions.input("t1", { kind: "wheel", x: 10, y: 20, dx: 0, dy: 100 });
		release();
		await drain();
		const deltas = send.mock.calls
			.slice(1)
			.map(([request]) => request.input.dy as number);
		expect(deltas.every((dy) => Math.abs(dy) <= 10000)).toBe(true);
		expect(deltas.reduce((sum, dy) => sum + dy, 0)).toBe(10100);
	} finally {
		await unmount();
	}
});
it("handback drops queued input for its tab but preserves other tabs and later input", async () => {
	control.mockResolvedValue({});
	const { actions, unmount, release } = await heldInput();
	try {
		actions.input("t1", { kind: "text", text: "xyz" });
		actions.input("t2", { kind: "text", text: "other" });
		await act(async () => {
			await actions.control.mutateAsync({ tab: "t1", to: "agent" });
		});
		actions.input("t1", { kind: "text", text: "new" });
		release();
		await drain();
		expect(control.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", to: "agent" }],
		]);
		expect(send.mock.calls).toEqual([
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "a" } }],
			[{ id: "th-1", tab: "t2", input: { kind: "text", text: "other" } }],
			[{ id: "th-1", tab: "t1", input: { kind: "text", text: "new" } }],
		]);
	} finally {
		await unmount();
	}
});
