// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { CanonicalEvent, OpenThread } from "@prismalens/wire";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadThreadSchemas } from "@/lib/thread-schemas-load";
import { renderHookWithAppSync as renderHook } from "@/test/render";
import { APPEND_MIN_MS, paced, useThreadWindow } from "./use-thread-window";
import type { WindowChange } from "./window-store";

vi.mock("@/lib/api/orpc-client", () => ({
	client: {
		threadRuns: {
			getEvents: vi.fn(),
			openWindow: vi.fn(),
			windowPage: vi.fn(),
			windowIndex: vi.fn(),
		},
	},
}));

// The schemas chunk loads when a test says so, as on a slow link (#1193 bar 16.12).
const schemasLoad = vi.hoisted(() => ({
	ready: null as unknown,
	pending: null as Promise<unknown> | null,
	release: null as null | (() => Promise<void>),
}));
vi.mock("@/lib/thread-schemas-load", async (actual) => {
	const real = await actual<typeof import("@/lib/thread-schemas-load")>();
	return {
		...real,
		threadSchemas: () => schemasLoad.ready,
		loadThreadSchemas: () => {
			schemasLoad.pending ??= new Promise((resolve) => {
				schemasLoad.release = async () => {
					schemasLoad.ready = await import("@/lib/thread-schemas");
					resolve(schemasLoad.ready);
				};
			});
			return schemasLoad.pending;
		},
	};
});

import { client } from "@/lib/api/orpc-client";

const mockedOpenWindow = vi.mocked(client.threadRuns.openWindow);
const mockedGetEvents = vi.mocked(client.threadRuns.getEvents);
const mockedWindowPage = vi.mocked(client.threadRuns.windowPage);
const mockedWindowIndex = vi.mocked(client.threadRuns.windowIndex);

function makeStepEvent(seq: number): CanonicalEvent {
	return {
		kind: "agent_step",
		runId: "run-1",
		branchId: "main",
		path: [],
		seq,
		label: null,
		text: `Step ${seq}`,
		toolCalls: [],
		ts: "2026-11-12T00:00:00Z",
	};
}

class MockEventSource {
	static instances: MockEventSource[] = [];
	url: string;
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;

	constructor(url: string) {
		this.url = url;
		MockEventSource.instances.push(this);
	}

	listeners = new Map<string, (m: { data: string }) => void>();
	addEventListener(name: string, fn: (m: { data: string }) => void) {
		this.listeners.set(name, fn);
	}
	emit(name: string, data: unknown) {
		this.listeners.get(name)?.({ data: JSON.stringify(data) });
	}
	removeEventListener() {}
	close() {
		this.readyState = 2;
	}
}

describe("useThreadWindow", () => {
	const originalEventSource = globalThis.EventSource;

	beforeEach(() => {
		vi.clearAllMocks();
		MockEventSource.instances = [];
		schemasLoad.ready = null;
		schemasLoad.pending = null;
		schemasLoad.release = null;
		globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
	});

	afterEach(() => {
		globalThis.EventSource = originalEventSource;
	});

	it('useThreadWindow("t1", {enabled: true, live: false}) with openWindow resolving to a minimal OpenThread: gen: 0 and revision: 2; an index with no turns or entries, total: 0 and lost: 0; a page holding two items, main:0 and main:1; a state with empty arrays. That open makes exactly 1 openWindow call, 0 getEvents calls, 0 windowPage calls and 0 windowIndex calls. result.current.items.map(i => i.key) equals ["main:0", "main:1"].', async () => {
		const e0 = makeStepEvent(0);
		const e1 = makeStepEvent(1);

		const minimalOpen: OpenThread = {
			gen: 0,
			revision: 2,
			index: {
				gen: 0,
				revision: 2,
				total: 0,
				lost: 0,
				turns: [],
				entries: [],
			},
			page: {
				gen: 0,
				revision: 2,
				lo: "main:0",
				hi: "main:1",
				hasBefore: false,
				hasAfter: false,
				items: [
					{ key: "main:0", ordinal: 0, event: e0 },
					{ key: "main:1", ordinal: 1, event: e1 },
				],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: {
				openAsks: [],
				queue: [],
			},
			landing: null,
		};

		mockedOpenWindow.mockResolvedValueOnce(minimalOpen);

		const { result } = renderHook(() =>
			useThreadWindow("t1", { enabled: true, live: false }),
		);

		await vi.waitFor(() => {
			expect(result.current.items.map((i) => i.key)).toEqual([
				"main:0",
				"main:1",
			]);
		});

		expect(mockedOpenWindow).toHaveBeenCalledTimes(1);
		expect(mockedOpenWindow).toHaveBeenCalledWith({
			id: "t1",
			fold: true,
		});
		expect(mockedGetEvents).toHaveBeenCalledTimes(0);
		expect(mockedWindowPage).toHaveBeenCalledTimes(0);
		expect(mockedWindowIndex).toHaveBeenCalledTimes(0);
	});

	it("stub EventSource on globalThis with a class that records constructions, so no real stream opens. With live: false, no EventSource is constructed.", async () => {
		const minimalOpen: OpenThread = {
			gen: 0,
			revision: 2,
			index: {
				gen: 0,
				revision: 2,
				total: 0,
				lost: 0,
				turns: [],
				entries: [],
			},
			page: {
				gen: 0,
				revision: 2,
				lo: null,
				hi: null,
				hasBefore: false,
				hasAfter: false,
				items: [],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: {
				openAsks: [],
				queue: [],
			},
			landing: null,
		};

		mockedOpenWindow.mockResolvedValueOnce(minimalOpen);

		renderHook(() => useThreadWindow("t1", { enabled: true, live: false }));

		await vi.waitFor(() => {
			expect(mockedOpenWindow).toHaveBeenCalledTimes(1);
		});

		expect(MockEventSource.instances).toHaveLength(0);
	});

	it("an ended thread's catch-up keeps a commit that arrived before its done frame while the schemas loaded (#1193 bar 16.12)", async () => {
		const e0 = makeStepEvent(0);
		mockedOpenWindow.mockResolvedValueOnce({
			gen: 0,
			revision: 2,
			index: { gen: 0, revision: 2, total: 0, lost: 0, turns: [], entries: [] },
			page: {
				gen: 0,
				revision: 2,
				lo: "main:0",
				hi: "main:0",
				hasBefore: false,
				hasAfter: false,
				items: [{ key: "main:0", ordinal: 0, event: e0 }],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: { openAsks: [], queue: [] },
			landing: null,
		});
		const { result } = renderHook(() =>
			useThreadWindow("t1", { enabled: true, live: false }),
		);
		await vi.waitFor(() =>
			expect(result.current.items.map((i) => i.key)).toEqual(["main:0"]),
		);

		act(() => result.current.pull());
		await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
		const es = MockEventSource.instances[0]!;
		act(() => {
			es.emit("commit", {
				gen: 0,
				through: 3,
				// A frame parses as the server sends it: a real run id.
				events: [
					{
						ordinal: 2,
						event: {
							...makeStepEvent(2),
							runId: "6ef16e05-6fe1-4e41-b7ad-054860c22368",
						},
					},
				],
				acks: [],
			});
			es.emit("done", { gen: 0, through: 3, lost: 0 });
		});
		await act(async () => schemasLoad.release?.());

		await vi.waitFor(() =>
			expect(result.current.items.map((i) => i.key)).toEqual([
				"main:0",
				"main:2",
			]),
		);
	});
	it("a reopened stream drops the live-only rows the closed one sent and keeps the committed ones: a crashed process never commits them (#1334 L3)", async () => {
		const runId = "6ef16e05-6fe1-4e41-b7ad-054860c22368";
		mockedOpenWindow.mockResolvedValueOnce({
			gen: 0,
			revision: 1,
			index: { gen: 0, revision: 1, total: 0, lost: 0, turns: [], entries: [] },
			page: {
				gen: 0,
				revision: 1,
				lo: "main:0",
				hi: "main:0",
				hasBefore: false,
				hasAfter: false,
				items: [{ key: "main:0", ordinal: 0, event: makeStepEvent(0) }],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: { openAsks: [], queue: [] },
			landing: null,
		});
		await act(async () => {
			loadThreadSchemas();
			await schemasLoad.release?.();
		});
		const { result, unmount } = renderHook(() =>
			useThreadWindow("t1", { enabled: true, live: true }),
		);
		await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
		const first = MockEventSource.instances[0]!;
		act(() => {
			first.onopen?.();
			first.emit("live", { gen: 0, event: { ...makeStepEvent(1), runId } });
		});
		await vi.waitFor(() =>
			expect(result.current.items.map((i) => i.key)).toEqual([
				"main:0",
				"main:1",
			]),
		);

		act(() => first.onerror?.());
		await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(2), {
			timeout: 3_000,
		});
		const second = MockEventSource.instances[1]!;
		expect(second.url).toBe(first.url);
		act(() => second.onopen?.());

		await vi.waitFor(() =>
			expect(result.current.items.map((i) => i.key)).toEqual(["main:0"]),
		);
		unmount();
	});

	it("a text frame ends the events as the reply's step until that step arrives, and a reconnect drops it until the new stream sends it again", async () => {
		const runId = "6ef16e05-6fe1-4e41-b7ad-054860c22368";
		mockedOpenWindow.mockResolvedValueOnce({
			gen: 0,
			revision: 1,
			index: { gen: 0, revision: 1, total: 0, lost: 0, turns: [], entries: [] },
			page: {
				gen: 0,
				revision: 1,
				lo: "main:0",
				hi: "main:0",
				hasBefore: false,
				hasAfter: false,
				items: [{ key: "main:0", ordinal: 0, event: makeStepEvent(0) }],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: { openAsks: [], queue: [] },
			landing: null,
		});
		await act(async () => {
			loadThreadSchemas();
			await schemasLoad.release?.();
		});
		const { result, unmount } = renderHook(() =>
			useThreadWindow(runId, { enabled: true, live: true }),
		);
		const texts = () =>
			result.current.events.flatMap((e) =>
				e.kind === "agent_step" && e.branchId === "run" ? [e.text] : [],
			);
		const text = (t: string) => ({
			gen: 0,
			lane: "text",
			text: t,
			seq: 1,
			ts: "2026-11-12T00:00:05.000Z",
		});
		await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
		const first = MockEventSource.instances[0]!;
		act(() => {
			first.onopen?.();
			first.emit("text", text("One.\n\n"));
		});
		await vi.waitFor(() => expect(texts()).toEqual(["One.\n\n"]));
		expect(result.current.events.at(-1)).toMatchObject({ runId, seq: 1 });
		expect(result.current.items.map((i) => i.key)).toEqual(["main:0"]);

		act(() => first.onerror?.());
		await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(2), {
			timeout: 3_000,
		});
		const second = MockEventSource.instances[1]!;
		act(() => second.onopen?.());
		await vi.waitFor(() => expect(texts()).toEqual([]));

		act(() => second.emit("text", text("One.\n\nTwo.\n\n")));
		await vi.waitFor(() => expect(texts()).toEqual(["One.\n\nTwo.\n\n"]));

		act(() =>
			second.emit("live", {
				gen: 0,
				event: {
					...makeStepEvent(1),
					runId,
					branchId: "run",
					kind: "agent_step",
					text: "One.\n\nTwo.\n\nThree.",
					toolCalls: [],
				},
			}),
		);
		await vi.waitFor(() => expect(texts()).toEqual(["One.\n\nTwo.\n\nThree."]));
		expect(result.current.items.map((i) => i.key)).toEqual(["main:0", "run:1"]);
		unmount();
	});

	describe("a message stored while the window is being read again is on the page after it", () => {
		const runId = "6ef16e05-6fe1-4e41-b7ad-054860c22368";
		const page = (seqs: number[], hasAfter: boolean) => ({
			gen: 0,
			revision: 2,
			lo: `main:${seqs[0]}`,
			hi: `main:${seqs[seqs.length - 1]}`,
			hasBefore: seqs[0] !== 0,
			hasAfter,
			items: seqs.map((n) => ({
				key: `main:${n}`,
				ordinal: n,
				event: makeStepEvent(n),
			})),
			context: {
				stepsBefore: 0,
				endsBefore: 0,
				operatorsBefore: 0,
				agentBefore: false,
			},
			folded: [],
			target: null,
		});
		const openAt = (seqs: number[], hasAfter: boolean): OpenThread => ({
			gen: 0,
			revision: 2,
			index: { gen: 0, revision: 2, total: 0, lost: 0, turns: [], entries: [] },
			page: page(seqs, hasAfter),
			state: { openAsks: [], queue: [] },
			landing: null,
		});
		const stored = (es: MockEventSource, seq: number) =>
			es.emit("commit", {
				gen: 0,
				through: seq,
				events: [{ ordinal: seq, event: { ...makeStepEvent(seq), runId } }],
				acks: [[`main:${seq}`, seq]],
			});
		/** A live thread open on its first events, with more after them. */
		const start = async () => {
			mockedOpenWindow.mockResolvedValueOnce(openAt([0, 1], true));
			await act(async () => {
				loadThreadSchemas();
				await schemasLoad.release?.();
			});
			const hook = renderHook(() =>
				useThreadWindow("t1", { enabled: true, live: true }),
			);
			await vi.waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
			act(() => MockEventSource.instances[0]!.onopen?.());
			return hook;
		};
		const held = <T,>() => {
			let answer!: (v: T) => void;
			const wait = new Promise<T>((r) => {
				answer = r;
			});
			return { wait, answer };
		};
		const keys = (r: { current: { items: { key: string }[] } }) =>
			r.current.items.map((i) => i.key);

		it("going to the end", async () => {
			const { result, unmount } = await start();
			const read = held<OpenThread>();
			mockedOpenWindow.mockReturnValueOnce(read.wait);
			let gone!: Promise<void>;
			act(() => {
				gone = result.current.toTail();
			});
			act(() => stored(MockEventSource.instances[0]!, 3));
			await act(async () => {
				read.answer(openAt([1, 2], false));
				await gone;
			});
			await vi.waitFor(() =>
				expect(keys(result)).toEqual(["main:1", "main:2", "main:3"]),
			);
			unmount();
		});

		it("jumping to a message", async () => {
			const { result, unmount } = await start();
			const read = held<OpenThread["page"]>();
			mockedWindowPage.mockReturnValueOnce(read.wait);
			let found!: Promise<boolean>;
			act(() => {
				found = result.current.jumpTo("main:2");
			});
			act(() => stored(MockEventSource.instances[0]!, 3));
			await act(async () => {
				read.answer(page([1, 2], false));
				expect(await found).toBe(true);
			});
			await vi.waitFor(() =>
				expect(keys(result)).toEqual(["main:1", "main:2", "main:3"]),
			);
			unmount();
		});

		it("when the stream dropped and came back meanwhile", async () => {
			const { result, unmount } = await start();
			const read = held<OpenThread>();
			mockedOpenWindow.mockReturnValueOnce(read.wait);
			let gone!: Promise<void>;
			act(() => {
				gone = result.current.toTail();
			});
			act(() => MockEventSource.instances[0]!.onerror?.());
			await vi.waitFor(
				() => expect(MockEventSource.instances).toHaveLength(2),
				{ timeout: 3_000 },
			);
			act(() => {
				MockEventSource.instances[1]!.onopen?.();
				stored(MockEventSource.instances[1]!, 3);
			});
			await act(async () => {
				read.answer(openAt([1, 2], false));
				await gone;
			});
			await vi.waitFor(() =>
				expect(keys(result)).toEqual(["main:1", "main:2", "main:3"]),
			);
			unmount();
		});
	});

	it("with a live stream, setting document.visibilityState to hidden and dispatching visibilitychange closes EventSource after 5 s (not before); visible again reopens with same after= cursor", async () => {
		const e0 = makeStepEvent(0);
		const minimalOpen: OpenThread = {
			gen: 0,
			revision: 2,
			index: { gen: 0, revision: 2, total: 0, lost: 0, turns: [], entries: [] },
			page: {
				gen: 0,
				revision: 2,
				lo: "main:0",
				hi: "main:0",
				hasBefore: false,
				hasAfter: false,
				items: [{ key: "main:0", ordinal: 0, event: e0 }],
				context: {
					stepsBefore: 0,
					endsBefore: 0,
					operatorsBefore: 0,
					agentBefore: false,
				},
				folded: [],
				target: null,
			},
			state: { openAsks: [], queue: [] },
			landing: null,
		};
		mockedOpenWindow.mockResolvedValueOnce(minimalOpen);

		const { unmount } = renderHook(() =>
			useThreadWindow("t1", { enabled: true, live: true }),
		);

		await vi.waitFor(() => {
			expect(MockEventSource.instances).toHaveLength(1);
		});

		const firstES = MockEventSource.instances[0]!;
		expect(firstES.readyState).toBe(0);
		const initialUrl = firstES.url;
		expect(initialUrl).toContain("after=0.");

		vi.useFakeTimers();
		try {
			Object.defineProperty(document, "visibilityState", {
				value: "hidden",
				writable: true,
				configurable: true,
			});
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});

			act(() => {
				vi.advanceTimersByTime(4900);
			});
			expect(firstES.readyState).toBe(0);

			act(() => {
				vi.advanceTimersByTime(200);
			});
			expect(firstES.readyState).toBe(2);

			Object.defineProperty(document, "visibilityState", {
				value: "visible",
				writable: true,
				configurable: true,
			});
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});

			expect(MockEventSource.instances).toHaveLength(2);
			const secondES = MockEventSource.instances[1]!;
			expect(secondES.readyState).toBe(0);
			expect(secondES.url).toBe(initialUrl);
		} finally {
			vi.useRealTimers();
			Object.defineProperty(document, "visibilityState", {
				value: "visible",
				writable: true,
				configurable: true,
			});
			unmount();
		}
	});
});

describe("paced(store) (#1181)", () => {
	it("notifies a non-append change at once, synchronously", () => {
		let listener: (() => void) | undefined;
		let change: WindowChange = "replace";
		const store = {
			get change() {
				return change;
			},
			subscribe: (fn: () => void) => {
				listener = fn;
				return () => {
					listener = undefined;
				};
			},
		};
		const notify = vi.fn();
		const unsubscribe = paced(store)(notify);

		change = "update";
		listener?.();
		expect(notify).toHaveBeenCalledTimes(1);

		change = "prepend";
		listener?.();
		expect(notify).toHaveBeenCalledTimes(2);

		unsubscribe();
	});

	it("coalesces several append changes in a row to notify once", () => {
		vi.useFakeTimers();
		try {
			let listener: (() => void) | undefined;
			const store = {
				change: "append" as WindowChange,
				subscribe: (fn: () => void) => {
					listener = fn;
					return () => {
						listener = undefined;
					};
				},
			};
			const notify = vi.fn();
			const unsubscribe = paced(store)(notify);

			listener?.();
			listener?.();
			listener?.();
			expect(notify).toHaveBeenCalledTimes(0);

			vi.runAllTimers();
			expect(notify).toHaveBeenCalledTimes(1);

			unsubscribe();
		} finally {
			vi.useRealTimers();
		}
	});

	it("after a notify whose render took T ms, the next append notify waits max(APPEND_MIN_MS, 2*T)", () => {
		vi.useFakeTimers();
		try {
			let listener: (() => void) | undefined;
			const store = {
				change: "append" as WindowChange,
				subscribe: (fn: () => void) => {
					listener = fn;
					return () => {
						listener = undefined;
					};
				},
			};
			const notify = vi.fn();
			const unsubscribe = paced(store)(notify);

			let now = 1000;
			const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => now);

			listener?.();
			expect(notify).toHaveBeenCalledTimes(0);
			vi.advanceTimersByTime(0);
			expect(notify).toHaveBeenCalledTimes(1);

			expect(APPEND_MIN_MS).toBe(16);

			// Render took T = 20 ms, which exceeds APPEND_MIN_MS = 16
			now = 1020;
			vi.advanceTimersByTime(1);

			// Next append at now = 1020; nextAt = 1020 + max(16, 2 * 20) = 1060
			listener?.();
			expect(notify).toHaveBeenCalledTimes(1);

			now = 1059;
			vi.advanceTimersByTime(38);
			expect(notify).toHaveBeenCalledTimes(1);

			now = 1060;
			vi.advanceTimersByTime(2);
			expect(notify).toHaveBeenCalledTimes(2);

			// Render took T = 5 ms, where APPEND_MIN_MS (16 ms) exceeds 2*T (10 ms)
			now = 1065;
			vi.advanceTimersByTime(1);

			// Next append at now = 1065; wait is max(APPEND_MIN_MS, 2*5) = 16 ms
			listener?.();
			expect(notify).toHaveBeenCalledTimes(2);

			now = 1080;
			vi.advanceTimersByTime(14);
			expect(notify).toHaveBeenCalledTimes(2);

			now = 1081;
			vi.advanceTimersByTime(2);
			expect(notify).toHaveBeenCalledTimes(3);

			nowSpy.mockRestore();
			unsubscribe();
		} finally {
			vi.useRealTimers();
		}
	});

	it("a non-append change while an append is waiting notifies at once and cancels the wait", () => {
		vi.useFakeTimers();
		try {
			let listener: (() => void) | undefined;
			let change: WindowChange = "append";
			const store = {
				get change() {
					return change;
				},
				subscribe: (fn: () => void) => {
					listener = fn;
					return () => {
						listener = undefined;
					};
				},
			};
			const notify = vi.fn();
			const unsubscribe = paced(store)(notify);

			change = "append";
			listener?.();
			expect(notify).toHaveBeenCalledTimes(0);

			change = "replace";
			listener?.();
			expect(notify).toHaveBeenCalledTimes(1);

			vi.runAllTimers();
			expect(notify).toHaveBeenCalledTimes(1);

			unsubscribe();
		} finally {
			vi.useRealTimers();
		}
	});

	it("unsubscribe clears a pending timer", () => {
		vi.useFakeTimers();
		try {
			let listener: (() => void) | undefined;
			const store = {
				change: "append" as WindowChange,
				subscribe: (fn: () => void) => {
					listener = fn;
					return () => {
						listener = undefined;
					};
				},
			};
			const notify = vi.fn();
			const unsubscribe = paced(store)(notify);

			listener?.();
			expect(notify).toHaveBeenCalledTimes(0);

			unsubscribe();
			vi.runAllTimers();
			expect(notify).toHaveBeenCalledTimes(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
