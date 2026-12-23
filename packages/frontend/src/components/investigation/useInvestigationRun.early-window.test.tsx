// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	type CanonicalEvent,
	CanonicalEventSchema,
	type OpenThread,
} from "@prismalens/contracts";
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
import { client } from "@/lib/api/orpc-client";
import { loadThreadSchemas } from "@/lib/thread-schemas-load";
import { prefetchWindow } from "@/lib/thread-window/prefetch";
import { renderHookWithAppSync } from "@/test/render";
import { useInvestigationRun } from "./useInvestigationRun";

vi.mock("@/lib/api/orpc-client", async () => {
	const { createTanstackQueryUtils } = await import("@orpc/tanstack-query");
	const client = {
		investigations: {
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
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;
	private listeners = new Map<string, (m: { data: string }) => void>();

	constructor(readonly url: string) {
		FakeEventSource.instances.push(this);
		const after = Number(
			new URL(url, "http://localhost").searchParams.get("after")?.split(".")[1],
		);
		setTimeout(() => {
			if (this.readyState === 2) return;
			this.readyState = 1;
			this.onopen?.();
			const events = record
				.map((event, i) => ({ ordinal: i + 1, event }))
				.filter((row) => row.ordinal > after);
			this.emit("commit", {
				gen: 0,
				through: record.length,
				events,
				acks: [],
			});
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

const openWindow = vi.mocked(client.investigations.openWindow);
const advance = (ms: number) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

/** The route's prefetch reads `early`; the run then stores `stored` and ends before the row is read. */
async function openEndedThread(
	id: string,
	early: CanonicalEvent[],
	stored: CanonicalEvent[],
) {
	record = early;
	prefetchWindow(id, {});
	await advance(0);
	expect(openWindow.mock.calls).toEqual([[{ id, fold: true }]]);
	record = stored;
	const app = renderHookWithAppSync(() =>
		useInvestigationRun(id, { windowed: {} }),
	);
	await advance(10_000);
	return app;
}

describe("useInvestigationRun: a thread already ended when its row is first read", () => {
	const RealEventSource = globalThis.EventSource;

	beforeAll(async () => {
		await loadThreadSchemas();
	});

	beforeEach(() => {
		vi.resetAllMocks();
		vi.useFakeTimers();
		record = [];
		FakeEventSource.instances = [];
		globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
		vi.mocked(client.investigations.get).mockImplementation(
			async ({ id }) => ({ id, status: "completed", workspace: null }) as never,
		);
		vi.mocked(client.investigations.getStatus).mockResolvedValue({} as never);
		openWindow.mockImplementation(async () => openNow());
		vi.mocked(client.investigations.windowIndex).mockImplementation(async () =>
			index(),
		);
	});

	afterEach(() => {
		vi.useRealTimers();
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
});
