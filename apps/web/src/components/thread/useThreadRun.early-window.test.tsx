// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	CanonicalEventSchema,
	type OpenThread,
} from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { threadRunKeys } from "@/lib/api/hooks/use-thread-runs-orpc";
import { client } from "@/lib/api/orpc-client";
import { loadThreadSchemas } from "@/lib/thread-schemas-load";
import { prefetchWindow } from "@/lib/thread-window/prefetch";
import { HIDDEN_CLOSE_MS } from "@/lib/thread-window/use-thread-window";
import { renderHookWithAppSync } from "@/test/render";
import { useThreadRun } from "./useThreadRun";

vi.mock("@/lib/api/hooks/use-thread-line", () => ({
	useThreadLine: () => ({ data: undefined }),
}));
vi.mock("@/lib/api/orpc-client", async () => {
	const { createTanstackQueryUtils } = await import("@orpc/tanstack-query");
	const client = {
		threadRuns: {
			get: vi.fn(),
			list: vi.fn(),
			getEvents: vi.fn(),
			getStatus: vi.fn(),
			openWindow: vi.fn(),
			windowPage: vi.fn(),
			windowIndex: vi.fn(),
			answerAsk: vi.fn(),
			cancel: vi.fn(),
			message: vi.fn(),
		},
		threads: { rewindUndo: vi.fn(), rewindRestore: vi.fn() },
	};
	return { client, orpc: createTanstackQueryUtils(client as never) };
});

const base = {
	runId: "11111111-1111-4111-8111-111111111111",
	branchId: "main",
	path: [],
	label: null,
	ts: "2026-12-20T00:00:00.000Z",
};
const OPENED: CanonicalEvent = {
	...base,
	kind: "session_opened",
	seq: 0,
	how: "new",
	cause: "first",
	harness: "claude-code",
	model: null,
	carrier: "event",
};
const ASKED: CanonicalEvent = {
	...base,
	kind: "operator_message",
	seq: 1,
	text: "What changed?",
	mode: "queue",
	delivered: true,
};
const ANSWERED: CanonicalEvent = {
	...base,
	kind: "agent_step",
	seq: 2,
	text: "Only the README.",
	toolCalls: [],
};

/** What the server holds now; ordinals start at 1. */
let record: CanonicalEvent[] = [];

const index = () => ({
	gen: 0,
	revision: record.length,
	total: record.length,
	lost: 0,
	turns: [],
	entries: [],
});

function openNow(): OpenThread {
	const items = record.map((event, i) => ({
		key: `${event.branchId}:${event.seq}`,
		ordinal: i + 1,
		event,
	}));
	return {
		gen: 0,
		revision: record.length,
		index: index(),
		page: {
			gen: 0,
			revision: record.length,
			lo: items[0]?.key ?? null,
			hi: items.at(-1)?.key ?? null,
			hasBefore: false,
			hasAfter: false,
			items,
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
}

/** Answers a stream with the rows after its cursor, then `done`. */
class FakeEventSource {
	static readonly CLOSED = 2;
	static instances: FakeEventSource[] = [];
	/** The next stream sends only its first row and never `done`. */
	static cutNext = false;
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;
	private listeners = new Map<string, (m: { data: string }) => void>();

	constructor(readonly url: string) {
		FakeEventSource.instances.push(this);
		const after = Number(
			new URL(url, "http://localhost").searchParams.get("after")?.split(".")[1],
		);
		const cut = FakeEventSource.cutNext;
		FakeEventSource.cutNext = false;
		setTimeout(() => {
			if (this.readyState === 2) return;
			this.readyState = 1;
			this.onopen?.();
			const events = record
				.map((event, i) => ({ ordinal: i + 1, event }))
				.filter((row) => row.ordinal > after);
			const sent = cut ? events.slice(0, 1) : events;
			this.emit("commit", {
				gen: 0,
				through: cut ? (sent.at(-1)?.ordinal ?? after) : record.length,
				events: sent,
				acks: [],
			});
			// A cut stream stays open and beating, so only hiding can close it.
			if (cut) {
				const beats = setInterval(() => {
					if (this.readyState === 2) return clearInterval(beats);
					this.emit("beat", {});
				}, 500);
				return;
			}
			this.emit("done", { gen: 0, through: record.length, lost: 0 });
		}, 0);
	}
	addEventListener(name: string, fn: (m: { data: string }) => void) {
		this.listeners.set(name, fn);
	}
	removeEventListener() {}
	private emit(name: string, data: unknown) {
		this.listeners.get(name)?.({ data: JSON.stringify(data) });
	}
	close() {
		this.readyState = 2;
	}
}

const openWindow = vi.mocked(client.threadRuns.openWindow);
const advance = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

/** The route's prefetch reads `early`; the run then stores `stored` and ends before the row is read. */
async function openEndedThread(
	id: string,
	early: CanonicalEvent[],
	stored: CanonicalEvent[],
	queryClient?: QueryClient,
	settleMs = 10_000,
) {
	record = early;
	prefetchWindow(id, {});
	await advance(0);
	expect(openWindow.mock.calls).toEqual([[{ id, fold: true }]]);
	record = stored;
	const app = renderHookWithAppSync(() => useThreadRun(id, { windowed: {} }), {
		queryClient,
	});
	await advance(settleMs);
	return app;
}

describe("useThreadRun: a thread already ended when its row is first read", () => {
	const RealEventSource = globalThis.EventSource;

	beforeAll(async () => {
		await loadThreadSchemas();
	});

	beforeEach(() => {
		vi.resetAllMocks();
		vi.useFakeTimers();
		record = [];
		FakeEventSource.instances = [];
		FakeEventSource.cutNext = false;
		globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
		vi.mocked(client.threadRuns.get).mockImplementation(
			async ({ id }) => ({ id, status: "completed", workspace: null }) as never,
		);
		vi.mocked(client.threadRuns.getStatus).mockResolvedValue({} as never);
		openWindow.mockImplementation(async () => openNow());
		vi.mocked(client.threadRuns.windowIndex).mockImplementation(async () =>
			index(),
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		// Drops the override, so the document's own getter answers again.
		Reflect.deleteProperty(document, "visibilityState");
		globalThis.EventSource = RealEventSource;
	});

	it("shows the whole record when the early copy holds only the session opening", async () => {
		const full = [OPENED, ASKED, ANSWERED];
		expect(full.map((e) => CanonicalEventSchema.safeParse(e).success)).toEqual([
			true,
			true,
			true,
		]);
		const { result } = await openEndedThread(
			"aaaaaaaa-0000-4000-8000-000000000001",
			[OPENED],
			full,
		);

		expect(result.current.ended).toBe(true);
		expect(result.current.isActive).toBe(false);
		expect(result.current.events).toEqual(full);
	});

	it("shows the whole record when the early copy lacks only the answer", async () => {
		const full = [OPENED, ASKED, ANSWERED];
		const { result } = await openEndedThread(
			"aaaaaaaa-0000-4000-8000-000000000002",
			[OPENED, ASKED],
			full,
		);

		expect(result.current.ended).toBe(true);
		expect(result.current.isActive).toBe(false);
		expect(result.current.events).toEqual(full);
	});

	it("shows each event once when the early copy already holds the whole record", async () => {
		const full = [OPENED, ASKED, ANSWERED];
		const { result } = await openEndedThread(
			"aaaaaaaa-0000-4000-8000-000000000003",
			full,
			full,
		);

		expect(result.current.ended).toBe(true);
		expect(result.current.isActive).toBe(false);
		expect(result.current.events).toEqual(full);
	});

	it.each([
		["no events", [], "aaaaaaaa-0000-4000-8000-000000000004"],
		[
			"only the session opening",
			[OPENED],
			"aaaaaaaa-0000-4000-8000-000000000005",
		],
	] as const)(
		"stops asking once an ended thread whose record holds %s has settled",
		async (_name, stored, id) => {
			const { result } = await openEndedThread(id, [...stored], [...stored]);
			expect(result.current.ended).toBe(true);
			expect(result.current.events).toEqual(stored);
			const reads = openWindow.mock.calls.length;
			const streams = FakeEventSource.instances.length;

			await advance(60_000);

			expect(openWindow.mock.calls.length).toBe(reads);
			expect(FakeEventSource.instances.length).toBe(streams);
			expect(result.current.events).toEqual(stored);
		},
	);

	async function setVisibility(state: "hidden" | "visible") {
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => state,
		});
		await act(async () => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
	}

	async function hideThenShow() {
		await setVisibility("hidden");
		await advance(HIDDEN_CLOSE_MS + 1_000);
		await setVisibility("visible");
		await advance(10_000);
	}

	const streamUrl = (id: string, ordinal: number) =>
		`/api/threads/${id}/stream?v=2&after=0.${ordinal}`;
	const urls = () => FakeEventSource.instances.map((s) => s.url);

	it("opens no second stream or completion refresh when a tab is shown again after the catch-up finished", async () => {
		const id = "aaaaaaaa-0000-4000-8000-000000000006";
		const full = [OPENED, ASKED, ANSWERED];
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const invalidate = vi.spyOn(queryClient, "invalidateQueries");
		const refresh = [
			[{ queryKey: threadRunKeys.detail(id) }],
			[{ queryKey: threadRunKeys.lists() }],
		];
		const { result } = await openEndedThread(id, [OPENED], full, queryClient);
		expect(result.current.events).toEqual(full);
		expect(urls()).toEqual([streamUrl(id, 1)]);
		expect(invalidate.mock.calls).toEqual(refresh);

		await hideThenShow();

		// One assertion, so a failure reports the streams and the refreshes together.
		expect({ streams: urls(), refreshes: invalidate.mock.calls }).toEqual({
			streams: [streamUrl(id, 1)],
			refreshes: refresh,
		});
	});

	it("reads a catch-up cut off by hiding again from its cursor when shown", async () => {
		const id = "aaaaaaaa-0000-4000-8000-000000000007";
		const full = [OPENED, ASKED, ANSWERED];
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const invalidate = vi.spyOn(queryClient, "invalidateQueries");
		FakeEventSource.cutNext = true;
		// Read the page before the tab is hidden, while the stream is still held.
		const { result } = await openEndedThread(
			id,
			[OPENED],
			full,
			queryClient,
			100,
		);
		expect(result.current.events).toEqual([OPENED, ASKED]);
		expect(urls()).toEqual([streamUrl(id, 1)]);
		expect(invalidate.mock.calls).toEqual([]);

		await setVisibility("hidden");
		await advance(HIDDEN_CLOSE_MS + 1_000);
		expect(urls()).toEqual([streamUrl(id, 1)]);
		expect(FakeEventSource.instances.map((s) => s.readyState)).toEqual([2]);
		await setVisibility("visible");
		await advance(10_000);

		expect(urls()).toEqual([streamUrl(id, 1), streamUrl(id, 2)]);
		expect(FakeEventSource.instances.map((s) => s.readyState)).toEqual([2, 2]);
		expect(result.current.events).toEqual(full);
		expect(invalidate.mock.calls).toEqual([
			[{ queryKey: threadRunKeys.detail(id) }],
			[{ queryKey: threadRunKeys.lists() }],
		]);
	});

	it("opens exactly one new stream for a pull after a finished catch-up", async () => {
		const id = "aaaaaaaa-0000-4000-8000-000000000008";
		const full = [OPENED, ASKED, ANSWERED];
		const { result } = await openEndedThread(id, [OPENED], full);
		expect(urls()).toEqual([streamUrl(id, 1)]);

		await act(async () => {
			result.current.window?.pull();
		});
		await advance(10_000);

		expect(urls()).toEqual([streamUrl(id, 1), streamUrl(id, 3)]);
		expect(result.current.events).toEqual(full);
	});

	const END = "2026-12-20T00:01:00.000Z";
	const LATER = "2026-12-20T00:05:00.000Z";
	// The row reads as ended before and after; a refused send puts the old end back.
	it.each([
		[
			"a later end",
			{ completedAt: END },
			{ completedAt: LATER },
			"aaaaaaaa-0000-4000-8000-000000000009",
		],
		[
			"the same end and later activity",
			{ completedAt: END, session: { lastActivityAt: END } },
			{ completedAt: END, session: { lastActivityAt: LATER } },
			"aaaaaaaa-0000-4000-8000-00000000000a",
		],
	])(
		"reads only what an ended thread stored since when its row comes back with %s",
		async (_name, before, after, id) => {
			const full = [OPENED, ASKED, ANSWERED];
			const more: CanonicalEvent[] = [
				...full,
				{ ...ASKED, seq: 3, text: "And the tests?" } as CanonicalEvent,
				{ ...ANSWERED, seq: 4, text: "All pass." } as CanonicalEvent,
			];
			let row: object = before;
			vi.mocked(client.threadRuns.get).mockImplementation(
				async ({ id }) =>
					({ id, status: "completed", workspace: null, ...row }) as never,
			);
			const queryClient = new QueryClient({
				defaultOptions: { queries: { retry: false } },
			});
			const { result } = await openEndedThread(id, full, full, queryClient);
			expect(result.current.events).toEqual(full);
			expect(urls()).toEqual([streamUrl(id, 3)]);

			record = more;
			row = after;
			await act(async () => {
				await queryClient.invalidateQueries({
					queryKey: threadRunKeys.detail(id),
				});
			});
			// The new row draws first; what it asks for is read after.
			await advance(0);
			await advance(60_000);

			expect(result.current.events).toEqual(more);
			expect(urls()).toEqual([streamUrl(id, 3), streamUrl(id, 3)]);
			expect(openWindow).toHaveBeenCalledTimes(1);
		},
	);
});
