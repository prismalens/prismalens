// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	CanonicalEvent,
	CommitFrame,
	DoneFrame,
	LiveFrame,
	LiveText,
} from "@prismalens/wire";
import {
	REPLAY_BUFFER_EVENTS,
	ResumableStream,
	type StreamSink,
	type StreamSource,
} from "./resumable-stream.js";

const RUN_ID = "run-1111-1111";

function makeEvent(seq: number, branchId = "main", message = "test"): CanonicalEvent {
	return {
		kind: "error",
		runId: RUN_ID,
		branchId,
		path: [],
		seq,
		ts: new Date("2026-07-05T00:00:00Z").toISOString(),
		message,
	};
}

interface StoredRow {
	seq: number;
	branchId: string;
	ordinal: number;
	event: string;
}

class FakeStreamSource implements StreamSource {
	gen = 0;
	revision = 0;
	lost = 0;
	status = "running";
	rowList: StoredRow[] = [];
	onLiveCallback: ((event: CanonicalEvent) => void) | null = null;
	onDoneCallback: (() => void) | null = null;
	onUnknownCallback: (() => void) | null = null;
	onTextCallback: ((text: LiveText) => void) | null = null;
	/** What the relay holds when a subscriber joins: replayed inside `subscribe`, as the relay does. */
	replay: { events: CanonicalEvent[]; texts: LiveText[] } = {
		events: [],
		texts: [],
	};
	onCommitCallback: ((what: "commit" | "reset") => void) | null = null;
	onBeforeYield: ((after: number, through: number) => void) | null = null;

	async head(
		_threadId: string,
	): Promise<{ gen: number; revision: number; lost: number; status: string }> {
		return {
			gen: this.gen,
			revision: this.revision,
			lost: this.lost,
			status: this.status,
		};
	}

	async *rows(
		_threadId: string,
		after: number,
		through: number,
	): AsyncIterable<StoredRow[]> {
		if (this.onBeforeYield) {
			this.onBeforeYield(after, through);
		}
		const matching = this.rowList.filter(
			(r) => r.ordinal > after && r.ordinal <= through,
		);
		yield matching;
	}

	parseRow(_threadId: string, raw: string): CanonicalEvent | null {
		try {
			return JSON.parse(raw) as CanonicalEvent;
		} catch {
			return null;
		}
	}

	subscribe(
		_threadId: string,
		onEvent: (event: CanonicalEvent) => void,
		onDone: () => void,
		onUnknown: () => void,
		onText?: (text: LiveText) => void,
	): { unsubscribe: () => void } {
		this.onLiveCallback = onEvent;
		this.onDoneCallback = onDone;
		this.onUnknownCallback = onUnknown;
		this.onTextCallback = onText ?? null;
		for (const event of this.replay.events) onEvent(event);
		for (const text of this.replay.texts) onText?.(text);
		return {
			unsubscribe: () => {
				this.onLiveCallback = null;
				this.onDoneCallback = null;
				this.onUnknownCallback = null;
			},
		};
	}

	async committed(
		_threadId: string,
		keys: { branchId: string; seq: number }[],
	): Promise<StoredRow[]> {
		return this.rowList.filter((r) =>
			keys.some((k) => k.branchId === r.branchId && k.seq === r.seq),
		);
	}

	onCommit(
		_threadId: string,
		fn: (what: "commit" | "reset") => void,
	): () => void {
		this.onCommitCallback = fn;
		return () => {
			this.onCommitCallback = null;
		};
	}
}

class RecordingStreamSink implements StreamSink {
	frames: { name: string; data: unknown; id?: string }[] = [];
	closed: boolean | null = null;

	send(name: string, data: unknown, id?: string): void {
		this.frames.push({ name, data, id });
	}

	close(clean: boolean): void {
		this.closed = clean;
	}
}

describe("ResumableStream", () => {
	it("Resume from 0.2 with rows 1..5 sends one commit frame whose acks are ordinals 3..5 and whose through is 5. The sink's id is 0.5", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 5;
		for (let i = 1; i <= 5; i++) {
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		}
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 2 }, sink);

		await stream.start();

		expect(sink.frames).toHaveLength(1);
		const commit = sink.frames[0];
		expect(commit.name).toBe("commit");
		expect(commit.id).toBe("0.5");
		const data = commit.data as CommitFrame;
		expect(data.through).toBe(5);
		expect(data.acks).toEqual([
			["main:3", 3],
			["main:4", 4],
			["main:5", 5],
		]);
		stream.stop();
	});

	it("A cursor whose gen differs sends reset with the source's gen, and closes clean", async () => {
		const source = new FakeStreamSource();
		source.gen = 2;
		source.revision = 10;
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 1, ordinal: 5 }, sink);

		await stream.start();

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("reset");
		expect(sink.frames[0].data).toEqual({ gen: 2 });
		expect(sink.closed).toBe(true);
		stream.stop();
	});

	it("Relay onDone fired DURING the replay (call it from inside the fake rows() before it yields) sends done only after the commit frame. Done's through is the last ordinal", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 3;
		for (let i = 1; i <= 3; i++) {
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		}
		source.onBeforeYield = () => {
			source.onDoneCallback?.();
		};

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);

		await stream.start();

		expect(sink.frames.map((f) => f.name)).toEqual(["commit", "done"]);
		const done = sink.frames[1].data as DoneFrame;
		expect(done.through).toBe(3);
		expect(sink.closed).toBe(true);
		stream.stop();
	});

	it("Emit before commit: a live event main:9 is sent as live. When row ordinal 6 with key main:9 is then committed and pull() runs, the commit frame acks [\"main:9\",6] and its events is empty", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 5;
		for (let i = 1; i <= 5; i++) {
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		}
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 5 }, sink);

		await stream.start();
		expect(sink.frames).toHaveLength(0); // initial start caught up to 5

		// Live event arrives
		const liveEvent = makeEvent(9, "main");
		source.onLiveCallback?.(liveEvent);

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("live");
		expect((sink.frames[0].data as LiveFrame).event).toEqual(liveEvent);

		// Now row 6 arrives with key main:9
		source.revision = 6;
		source.rowList.push({
			seq: 9,
			branchId: "main",
			ordinal: 6,
			event: JSON.stringify(liveEvent),
		});

		await stream.pull();

		expect(sink.frames).toHaveLength(2);
		expect(sink.frames[1].name).toBe("commit");
		const commitData = sink.frames[1].data as CommitFrame;
		expect(commitData.acks).toEqual([["main:9", 6]]);
		expect(commitData.events).toEqual([]);
		stream.stop();
	});

	it("UNKNOWN with the head status completed sends done. UNKNOWN with status running closes with clean=false and sends no done", async () => {
		// Case 1: head status completed
		const source1 = new FakeStreamSource();
		source1.gen = 0;
		source1.revision = 2;
		source1.status = "completed";
		const sink1 = new RecordingStreamSink();
		const stream1 = new ResumableStream(source1, "thread-1", { gen: 0, ordinal: 2 }, sink1);

		await stream1.start();
		source1.onUnknownCallback?.();
		// Allow finish to run
		await vi.advanceTimersByTimeAsync(10);

		expect(sink1.frames.map((f) => f.name)).toContain("done");
		expect(sink1.closed).toBe(true);
		stream1.stop();

		// Case 2: head status running
		const source2 = new FakeStreamSource();
		source2.gen = 0;
		source2.revision = 2;
		source2.status = "running";
		const sink2 = new RecordingStreamSink();
		const stream2 = new ResumableStream(source2, "thread-1", { gen: 0, ordinal: 2 }, sink2);

		await stream2.start();
		source2.onUnknownCallback?.();
		await vi.advanceTimersByTimeAsync(10);

		expect(sink2.frames.map((f) => f.name)).not.toContain("done");
		expect(sink2.closed).toBe(false);
		stream2.stop();
	});

	it("A gap longer than 50 rows (rows 1..120, cursor 0.0) is fully acked across the commit frames, ending at through 120", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 120;
		for (let i = 1; i <= 120; i++) {
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		}
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);

		await stream.start();

		const commitFrames = sink.frames.filter((f) => f.name === "commit");
		// Rows are read in ranges of 500 ordinals, so 120 rows make one frame.
		expect(commitFrames).toHaveLength(1);
		const allAcks = commitFrames.flatMap((f) => (f.data as CommitFrame).acks);
		expect(allAcks).toHaveLength(120);
		expect(allAcks[0]).toEqual(["main:1", 1]);
		expect(allAcks[119]).toEqual(["main:120", 120]);
		const lastFrame = commitFrames[commitFrames.length - 1].data as CommitFrame;
		expect(lastFrame.through).toBe(120);
		stream.stop();
	});

	it("More than 1,000 live events during the replay sends resync", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 1;
		source.rowList.push({
			seq: 1,
			branchId: "main",
			ordinal: 1,
			event: JSON.stringify(makeEvent(1)),
		});
		source.onBeforeYield = () => {
			for (let i = 1; i <= 1001; i++) {
				source.onLiveCallback?.(makeEvent(i, "main"));
			}
		};

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);

		await stream.start();

		expect(sink.frames.map((f) => f.name)).toContain("resync");
		expect(sink.closed).toBe(true);
		stream.stop();
	});

	it("A reset ping while streaming sends reset with the head's gen and closes clean", async () => {
		const source = new FakeStreamSource();
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();
		source.gen = 4;
		source.onCommitCallback?.("reset");
		await vi.advanceTimersByTimeAsync(0);
		expect(sink.frames.map((f) => [f.name, f.data])).toEqual([["reset", { gen: 4 }]]);
		expect(sink.closed).toBe(true);
	});

	it("A live event repeated after replay is sent once, and nothing is sent after stop", async () => {
		const source = new FakeStreamSource();
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();
		const live = makeEvent(7);
		source.onLiveCallback?.(live);
		source.onLiveCallback?.(live);
		expect(sink.frames.map((f) => [f.name, f.data])).toEqual([
			["live", { gen: 0, event: live }],
		]);
		stream.stop();
		expect(source.onLiveCallback).toBeNull();
		expect(sink.frames).toHaveLength(1);
	});

	it("A stream opened with no cursor starts at the head's revision and replays nothing", async () => {
		const source = new FakeStreamSource();
		source.revision = 3;
		for (let i = 1; i <= 3; i++)
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", null, sink);
		await stream.start();
		expect(sink.frames).toEqual([]);
		stream.stop();
	});

	it("Committing more than 5,000 rows evicts the oldest keys from the bounded set", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 5002;
		for (let i = 1; i <= 5002; i++) {
			source.rowList.push({
				seq: i,
				branchId: "main",
				ordinal: i,
				event: JSON.stringify(makeEvent(i)),
			});
		}
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);

		await stream.start();

		expect(sink.frames).toHaveLength(1);
		const commit = sink.frames[0].data as CommitFrame;
		expect(commit.acks).toHaveLength(5002);
		expect(commit.through).toBe(5002);

		const evictedLive = makeEvent(1, "main");
		source.onLiveCallback?.(evictedLive);
		const retainedLive = makeEvent(5002, "main");
		source.onLiveCallback?.(retainedLive);

		expect(sink.frames).toHaveLength(2);
		expect(sink.frames[1].name).toBe("live");
		expect((sink.frames[1].data as LiveFrame).event).toEqual(evictedLive);
		stream.stop();
	});

	it("A commit notification from onCommit triggers pull and sends new committed rows", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 1;
		source.rowList.push({
			seq: 1,
			branchId: "main",
			ordinal: 1,
			event: JSON.stringify(makeEvent(1)),
		});
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 1 }, sink);
		await stream.start();
		expect(sink.frames).toHaveLength(0);

		source.revision = 2;
		source.rowList.push({
			seq: 2,
			branchId: "main",
			ordinal: 2,
			event: JSON.stringify(makeEvent(2)),
		});
		source.onCommitCallback?.("commit");
		await vi.advanceTimersByTimeAsync(10);

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("commit");
		const commit = sink.frames[0].data as CommitFrame;
		expect(commit.through).toBe(2);
		expect(commit.acks).toEqual([["main:2", 2]]);
		stream.stop();
	});

	it("The periodic pull tick checks for new committed rows after the interval", async () => {
		vi.useFakeTimers();
		try {
			const source = new FakeStreamSource();
			source.gen = 0;
			source.revision = 1;
			source.rowList.push({
				seq: 1,
				branchId: "main",
				ordinal: 1,
				event: JSON.stringify(makeEvent(1)),
			});
			const sink = new RecordingStreamSink();
			const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 1 }, sink);
			await stream.start();
			expect(sink.frames).toHaveLength(0);

			source.revision = 2;
			source.rowList.push({
				seq: 2,
				branchId: "main",
				ordinal: 2,
				event: JSON.stringify(makeEvent(2)),
			});

			await vi.advanceTimersByTimeAsync(5000);

			expect(sink.frames).toHaveLength(1);
			expect(sink.frames[0].name).toBe("commit");
			const commit = sink.frames[0].data as CommitFrame;
			expect(commit.through).toBe(2);
			stream.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("Live events and terminal callbacks delivered after the stream is stopped are ignored", async () => {
		const source = new FakeStreamSource();
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();

		const onLive = source.onLiveCallback;
		const onDone = source.onDoneCallback;
		stream.stop();

		onLive?.(makeEvent(99));
		onDone?.();
		await vi.advanceTimersByTimeAsync(10);

		expect(sink.frames).toHaveLength(0);
	});

	it("A failure during pullOnce is caught by the pull chain without unhandled rejection", async () => {
		const source = new FakeStreamSource();
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();

		source.head = () => Promise.reject(new Error("head read failure"));
		await expect(stream.pull()).resolves.toBeUndefined();
		stream.stop();
	});

	it("A generation change detected during pull sends reset with the new generation and closes clean", async () => {
		const source = new FakeStreamSource();
		source.gen = 1;
		source.revision = 3;
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 1, ordinal: 3 }, sink);
		await stream.start();
		expect(sink.frames).toHaveLength(0);

		source.gen = 2;
		await stream.pull();

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("reset");
		expect(sink.frames[0].data).toEqual({ gen: 2 });
		expect(sink.closed).toBe(true);
		stream.stop();
	});

	it("An empty batch from rows is skipped during pull", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 2;
		source.rowList.push({
			seq: 2,
			branchId: "main",
			ordinal: 2,
			event: JSON.stringify(makeEvent(2)),
		});
		source.rows = async function* (_threadId, after, through) {
			yield [];
			yield this.rowList.filter((r) => r.ordinal > after && r.ordinal <= through);
		};

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("commit");
		const commit = sink.frames[0].data as CommitFrame;
		expect(commit.through).toBe(2);
		stream.stop();
	});

	it("A committed row with unparseable event JSON is acked but omitted from commit frame events", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 1;
		source.rowList.push({
			seq: 1,
			branchId: "main",
			ordinal: 1,
			event: "{not-valid-json",
		});
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		await stream.start();

		expect(sink.frames).toHaveLength(1);
		expect(sink.frames[0].name).toBe("commit");
		const commit = sink.frames[0].data as CommitFrame;
		expect(commit.acks).toEqual([["main:1", 1]]);
		expect(commit.events).toEqual([]);
		stream.stop();
	});

	it.each([
		{
			read: "committed rows",
			end: "onDoneCallback" as const,
			fail: (s: FakeStreamSource) => {
				s.revision = 3;
				s.rows = async function* () {
					throw new Error("database is locked");
				};
			},
		},
		{
			read: "acks of live events",
			end: "onDoneCallback" as const,
			fail: (s: FakeStreamSource) => {
				s.committed = () => Promise.reject(new Error("database is locked"));
			},
		},
		{
			read: "head",
			end: "onUnknownCallback" as const,
			fail: (s: FakeStreamSource) => {
				s.head = () => Promise.reject(new Error("database is locked"));
			},
		},
	])("A final read of the $read that fails closes unclean and sends no done, so the reader comes back for the rest", async ({ end, fail }) => {
		const source = new FakeStreamSource();
		source.revision = 2;
		source.status = "completed";
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 2 }, sink);
		await stream.start();
		source.onLiveCallback?.(makeEvent(3));
		await vi.advanceTimersByTimeAsync(0);

		fail(source);
		source[end]?.();
		await vi.advanceTimersByTimeAsync(10);

		expect([sink.frames.map((f) => f.name), sink.closed]).toEqual([["live"], false]);
	});

	it("Stopping the stream while finish is awaiting its final pull prevents sending done", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 2;
		let releasePull = () => {};
		const pendingPull = new Promise<void>((resolve) => {
			releasePull = resolve;
		});
		source.rows = async function* () {
			await pendingPull;
			yield [];
		};

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 2 }, sink);
		await stream.start();

		source.onDoneCallback?.();
		stream.stop();
		releasePull();
		await vi.advanceTimersByTimeAsync(10);

		expect(sink.frames.map((f) => f.name)).toEqual([]);
	});

	it("Stopping the stream while reset is awaiting head prevents closing the sink again", async () => {
		const source = new FakeStreamSource();
		source.gen = 0;
		source.revision = 1;
		let releaseHead = () => {};
		const pendingHead = new Promise<{ gen: number; revision: number; lost: number; status: string }>(
			(resolve) => {
				releaseHead = () => resolve({ gen: 5, revision: 1, lost: 0, status: "running" });
			},
		);

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 1 }, sink);
		await stream.start();

		source.head = () => pendingHead;
		source.onCommitCallback?.("reset");
		stream.stop();
		releaseHead();
		await vi.advanceTimersByTimeAsync(10);

		expect(sink.closed).toBeNull();
	});

	it("A finished run's relay replays committed events to a subscriber with no cursor; each is acked by its ordinal before done", async () => {
		const source = new FakeStreamSource();
		source.revision = 3;
		source.status = "completed";
		const events = [1, 2, 3].map((seq) => makeEvent(seq, "main", `step ${seq}`));
		source.rowList = events.map((e, i) => ({
			seq: e.seq,
			branchId: "main",
			ordinal: i + 1,
			event: JSON.stringify(e),
		}));
		const subscribe = source.subscribe.bind(source);
		source.subscribe = (threadId, onEvent, onDone, onUnknown) => {
			const relay = subscribe(threadId, onEvent, onDone, onUnknown);
			for (const e of events) onEvent(e);
			onDone();
			return relay;
		};

		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", null, sink);
		await stream.start();
		await vi.waitFor(() => expect(sink.closed).toBe(true));

		const live = sink.frames
			.filter((f) => f.name === "live")
			.map((f) => (f.data as LiveFrame).event.seq);
		const acks = sink.frames
			.filter((f) => f.name === "commit")
			.flatMap((f) => (f.data as CommitFrame).acks);
		expect(live).toEqual([1, 2, 3]);
		expect(acks).toEqual([
			["main:1", 1],
			["main:2", 2],
			["main:3", 3],
		]);
		expect(sink.frames.at(-1)).toEqual({
			name: "done",
			data: { gen: 0, through: 3, lost: 0 },
			id: undefined,
		});
	});
});

describe("A reader", () => {
	/** An answer the test gives when it chooses. */
	function held<T>() {
		let give!: (value: T) => void;
		const answer = new Promise<T>((resolve) => {
			give = resolve;
		});
		return { answer, give };
	}
	const headAt = (revision: number, gen = 0) => ({
		gen,
		revision,
		lost: 0,
		status: "running",
	});
	const stored = (ordinal: number): StoredRow => ({
		seq: ordinal,
		branchId: "main",
		ordinal,
		event: JSON.stringify(makeEvent(ordinal)),
	});
	/** What the stream still holds of its source. */
	const listening = (source: FakeStreamSource) =>
		[source.onLiveCallback, source.onDoneCallback, source.onCommitCallback].filter(Boolean)
			.length;

	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("that leaves during the first read leaves no timer, no listener and no later read", async () => {
		const source = new FakeStreamSource();
		source.rowList = [stored(1)];
		const first = held<ReturnType<typeof headAt>>();
		const head = vi.spyOn(source, "head").mockReturnValue(first.answer);
		const rows = vi.spyOn(source, "rows");
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		const started = stream.start();
		await vi.waitFor(() => expect(head).toHaveBeenCalledTimes(1));

		stream.stop();
		first.give(headAt(1));
		await started;

		expect(vi.getTimerCount()).toBe(0);
		expect(listening(source)).toBe(0);
		expect(head).toHaveBeenCalledTimes(1);
		expect(rows).not.toHaveBeenCalled();
		expect(sink.frames).toEqual([]);
	});

	it("that leaves at once has nothing read for it", async () => {
		const source = new FakeStreamSource();
		const head = vi.spyOn(source, "head");
		const stream = new ResumableStream(source, "thread-1", null, new RecordingStreamSink());

		const started = stream.start();
		stream.stop();
		await started;

		expect(head).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("dropped inside the subscribe call, by a replay too long to hold, keeps no listener", async () => {
		const source = new FakeStreamSource();
		const subscribe = source.subscribe.bind(source);
		vi.spyOn(source, "subscribe").mockImplementation((id, onEvent, onDone, onUnknown) => {
			const subscribed = subscribe(id, onEvent, onDone, onUnknown);
			for (let seq = 0; seq <= REPLAY_BUFFER_EVENTS; seq++) onEvent(makeEvent(seq));
			return subscribed;
		});
		const head = vi.spyOn(source, "head");
		const sink = new RecordingStreamSink();

		await new ResumableStream(source, "thread-1", null, sink).start();

		expect(sink.frames).toEqual([{ name: "resync", data: { gen: 0 }, id: undefined }]);
		expect(sink.closed).toBe(true);
		expect(listening(source)).toBe(0);
		expect(head).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("that leaves during a read of rows is sent none of them, and no further read starts", async () => {
		const source = new FakeStreamSource();
		source.revision = 2;
		const range = held<StoredRow[]>();
		const furtherRange = vi.fn();
		const rows = vi.spyOn(source, "rows").mockImplementation(async function* () {
			yield await range.answer;
			furtherRange();
		});
		const head = vi.spyOn(source, "head");
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 0, ordinal: 0 }, sink);
		const started = stream.start();
		await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(1));
		const queued = stream.pull();
		const before = head.mock.calls.length;

		stream.stop();
		range.give([stored(1)]);
		await started;
		await queued;

		expect(sink.frames).toEqual([]);
		expect(head).toHaveBeenCalledTimes(before);
		expect(rows).toHaveBeenCalledTimes(1);
		expect(furtherRange).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("is told to reconnect when the read a reset needs fails", async () => {
		const source = new FakeStreamSource();
		const sink = new RecordingStreamSink();
		await new ResumableStream(source, "thread-1", null, sink).start();
		vi.spyOn(source, "head").mockRejectedValue(new Error("database is locked"));

		source.onCommitCallback?.("reset");
		await vi.waitFor(() => expect(sink.closed).toBe(false));

		expect(sink.frames).toEqual([]);
		expect(listening(source)).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("gets a commit that lands while the stream opens once, whichever read is answered first", async () => {
		const source = new FakeStreamSource();
		source.gen = 4;
		source.revision = 3;
		source.rowList = [stored(1), stored(2), stored(3)];
		const first = held<ReturnType<typeof headAt>>();
		vi.spyOn(source, "head").mockReturnValueOnce(first.answer);
		const sink = new RecordingStreamSink();
		const stream = new ResumableStream(source, "thread-1", { gen: 4, ordinal: 2 }, sink);
		const started = stream.start();

		source.onCommitCallback?.("commit");
		await vi.advanceTimersByTimeAsync(0);
		expect(sink.frames).toEqual([]);
		first.give(headAt(3, 4));
		await started;
		await vi.advanceTimersByTimeAsync(0);

		expect(sink.frames.map((f) => [f.name, f.id, (f.data as CommitFrame).acks])).toEqual([
			["commit", "4.3", [["main:3", 3]]],
		]);
		expect(sink.closed).toBeNull();
		stream.stop();
	});
	describe("text frames", () => {
		const text = (t: string, lane: "text" | "thought" = "text"): LiveText => ({
			lane,
			text: t,
			seq: 3,
			ts: "2026-07-05T00:00:00.000Z",
		});
		const named = (sink: RecordingStreamSink, name: string) =>
			sink.frames.filter((f) => f.name === name).map((f) => f.data);

		it("sends each lane's text as a text frame with the generation, and sends the same text again when it comes again", async () => {
			const source = new FakeStreamSource();
			source.gen = 4;
			const sink = new RecordingStreamSink();
			const stream = new ResumableStream(source, "thread-1", null, sink);
			await stream.start();

			source.onTextCallback?.(text("One."));
			source.onTextCallback?.(text("One."));
			source.onTextCallback?.(text("Hm", "thought"));

			expect(sink.frames.map((f) => f.name)).toEqual(["text", "text", "text"]);
			expect(named(sink, "text")).toEqual([
				{ gen: 4, ...text("One.") },
				{ gen: 4, ...text("One.") },
				{ gen: 4, ...text("Hm", "thought") },
			]);
			expect(sink.frames.every((f) => f.id === undefined)).toBe(true);
			stream.stop();
		});

		it("does not send the empty text that says a lane's event took it", async () => {
			const source = new FakeStreamSource();
			const sink = new RecordingStreamSink();
			const stream = new ResumableStream(source, "thread-1", null, sink);
			await stream.start();

			source.onTextCallback?.(text(""));

			expect(sink.frames).toEqual([]);
			stream.stop();
		});

		it("sends what the relay replays at the join after the replayed events: the latest text of each lane, once", async () => {
			const source = new FakeStreamSource();
			source.replay = {
				events: [makeEvent(1), makeEvent(2)],
				texts: [text("Hm", "thought"), text("One. Two.")],
			};
			const sink = new RecordingStreamSink();
			const stream = new ResumableStream(source, "thread-1", null, sink);
			await stream.start();

			expect(sink.frames.map((f) => f.name)).toEqual([
				"live",
				"live",
				"text",
				"text",
			]);
			expect(named(sink, "text")).toEqual([
				{ gen: 0, ...text("Hm", "thought") },
				{ gen: 0, ...text("One. Two.") },
			]);
			stream.stop();
		});

		it("drops a text held during the replay when its lane's event took it before the replay ended", async () => {
			const source = new FakeStreamSource();
			source.revision = 1;
			source.rowList.push({
				seq: 1,
				branchId: "main",
				ordinal: 1,
				event: JSON.stringify(makeEvent(1)),
			});
			source.onBeforeYield = () => {
				source.onTextCallback?.(text("Half"));
				source.onTextCallback?.(text("Thinking", "thought"));
				source.onTextCallback?.(text(""));
				source.onLiveCallback?.(makeEvent(2));
			};
			const sink = new RecordingStreamSink();
			const stream = new ResumableStream(
				source,
				"thread-1",
				{ gen: 0, ordinal: 0 },
				sink,
			);
			await stream.start();

			expect(sink.frames.map((f) => f.name)).toEqual(["commit", "live", "text"]);
			expect(named(sink, "text")).toEqual([
				{ gen: 0, ...text("Thinking", "thought") },
			]);
			stream.stop();
		});
	});
});
