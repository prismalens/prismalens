// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type {
	CanonicalEvent,
	CommitFrame,
	DoneFrame,
	OpenThread,
	TextFrame,
	ThreadPage,
} from "@prismalens/wire";
import { describe, expect, it } from "vitest";
import { overlayAsks } from "./overlay";
import {
	LIVE_KEEP,
	SNAPSHOT_ITEMS,
	ThreadWindowStore,
} from "./window-store";

const RUN_ID = "00000000-0000-0000-0000-000000000001";

function operatorMessage(seq: number, text: string): CanonicalEvent {
	return {
		kind: "operator_message",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		text,
		mode: "queue",
		delivered: true,
		ts: "2026-11-12T00:00:00Z",
	};
}

function agentStep(
	seq: number,
	toolCallId?: string,
): CanonicalEvent {
	return {
		kind: "agent_step",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		label: null,
		text: "Working",
		toolCalls: toolCallId
			? [{ toolCallId, name: "read_file", args: {} }]
			: [],
		ts: "2026-11-12T00:00:00Z",
	};
}

function toolResult(
	seq: number,
	toolCallId: string,
): CanonicalEvent {
	return {
		kind: "tool_result",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		result: {
			name: "read_file",
			toolCallId,
			source: "read_file()",
			ok: true,
			preview: "content",
		},
		ts: "2026-11-12T00:00:00Z",
	};
}

function harnessToolCall(seq: number): CanonicalEvent {
	return {
		kind: "harness_tool_call",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		server: "server",
		name: "tool",
		at: "2026-11-12T00:00:00Z",
		turn: "first",
		ts: "2026-11-12T00:00:00Z",
	};
}

function errorEvent(seq: number): CanonicalEvent {
	return {
		kind: "error",
		runId: RUN_ID,
		branchId: "main",
		path: [],
		seq,
		message: "Failed",
		ts: "2026-11-12T00:00:00Z",
	};
}

function makePage(
	gen: number,
	items: { key: string; ordinal: number | null; event: CanonicalEvent }[],
	opts: {
		lo: string | null;
		hi: string | null;
		hasBefore: boolean;
		hasAfter: boolean;
		revision?: number;
	},
): ThreadPage {
	return {
		gen,
		revision: opts.revision ?? 10,
		lo: opts.lo,
		hi: opts.hi,
		hasBefore: opts.hasBefore,
		hasAfter: opts.hasAfter,
		items: items.map((it) => ({
			key: it.key,
			ordinal: it.ordinal ?? 0,
			event: it.event,
		})),
		context: {
			stepsBefore: 0,
			endsBefore: 0,
			operatorsBefore: 0,
			agentBefore: false,
		},
		folded: [],
		target: null,
	};
}

function makeOpen(
	gen: number,
	page: ThreadPage,
	revision = 10,
): OpenThread {
	return {
		gen,
		revision,
		index: {
			gen,
			revision,
			total: page.items.length,
			lost: 0,
			turns: [],
			entries: [],
		},
		page,
		state: {
			openAsks: [],
			queue: [],
		},
		landing: null,
	};
}

describe("ThreadWindowStore", () => {
	it("applyOpen of a page holding keys main:1..main:3 with revision 10 sets through to 10. sorted() gives those keys in order. hasBefore and hasAfter come from the page.", () => {
		const store = new ThreadWindowStore();
		const p1 = operatorMessage(1, "one");
		const p2 = operatorMessage(2, "two");
		const p3 = operatorMessage(3, "three");
		const page = makePage(
			1,
			[
				{ key: "main:2", ordinal: 2, event: p2 },
				{ key: "main:1", ordinal: 1, event: p1 },
				{ key: "main:3", ordinal: 3, event: p3 },
			],
			{
				lo: "main:1",
				hi: "main:3",
				hasBefore: true,
				hasAfter: false,
				revision: 10,
			},
		);
		const open = makeOpen(1, page, 10);

		store.applyOpen(open);

		expect(store.through).toBe(10);
		expect(store.sorted().map((it) => it.key)).toEqual([
			"main:1",
			"main:2",
			"main:3",
		]);
		expect(store.hasBefore).toBe(true);
		expect(store.hasAfter).toBe(false);
	});

	it("After an open at main:2..main:3, applyPage(page, \"before\") with main:0 and main:1 adds them, moves lo to \"main:0\", and sets change to \"prepend\".", () => {
		const store = new ThreadWindowStore();
		const p2 = operatorMessage(2, "two");
		const p3 = operatorMessage(3, "three");
		const openPage = makePage(
			1,
			[
				{ key: "main:2", ordinal: 2, event: p2 },
				{ key: "main:3", ordinal: 3, event: p3 },
			],
			{
				lo: "main:2",
				hi: "main:3",
				hasBefore: true,
				hasAfter: false,
			},
		);
		store.applyOpen(makeOpen(1, openPage));

		const p0 = operatorMessage(0, "zero");
		const p1 = operatorMessage(1, "one");
		const beforePage = makePage(
			1,
			[
				{ key: "main:0", ordinal: 0, event: p0 },
				{ key: "main:1", ordinal: 1, event: p1 },
			],
			{
				lo: "main:0",
				hi: "main:1",
				hasBefore: false,
				hasAfter: true,
			},
		);

		store.applyPage(beforePage, "before");

		expect(store.sorted().map((it) => it.key)).toEqual([
			"main:0",
			"main:1",
			"main:2",
			"main:3",
		]);
		expect(store.lo).toBe("main:0");
		expect(store.change).toBe("prepend");
	});

	it("a page that lands settles its edge in a new edges object, leaving the one a render read as it was (#1193)", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(
			makeOpen(
				1,
				makePage(1, [{ key: "main:2", ordinal: 2, event: operatorMessage(2, "two") }], {
					lo: "main:2",
					hi: "main:2",
					hasBefore: true,
					hasAfter: false,
				}),
			),
		);
		store.setEdge("before", "loading");
		const read = store.edges;

		store.applyPage(
			makePage(1, [{ key: "main:0", ordinal: 0, event: operatorMessage(0, "zero") }], {
				lo: "main:0",
				hi: "main:0",
				hasBefore: false,
				hasAfter: true,
			}),
			"before",
		);

		expect(read).toEqual({ before: "loading", after: "idle" });
		expect(store.edges).toEqual({ before: "idle", after: "idle" });
	});

	it("applyLive(gen, event) with an event past hi on a window with hasAfter false inserts it with ordinal null and moves hi to it.", () => {
		const store = new ThreadWindowStore();
		const p1 = operatorMessage(1, "one");
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: p1 }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: false,
			},
		);
		store.applyOpen(makeOpen(1, page));

		const liveEvent = operatorMessage(2, "two");
		store.applyLive(1, liveEvent);

		const items = store.sorted();
		expect(items.map((it) => it.key)).toEqual(["main:1", "main:2"]);
		expect(items[1]?.ordinal).toBeNull();
		expect(store.hi).toBe("main:2");
	});

	it("With hasAfter true, an operator_message past hi is not inserted, and newCount becomes 1.", () => {
		const store = new ThreadWindowStore();
		const p1 = operatorMessage(1, "one");
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: p1 }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: true,
			},
		);
		store.applyOpen(makeOpen(1, page));

		const pastEvent = operatorMessage(2, "two");
		store.applyLive(1, pastEvent);

		expect(store.sorted().map((it) => it.key)).toEqual(["main:1"]);
		expect(store.newCount).toBe(1);
	});

	it("A tool_result whose call's agent_step is in the window is inserted even when its key is past hi with hasAfter true.", () => {
		const store = new ThreadWindowStore();
		const step = agentStep(1, "call-1");
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: step }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: true,
			},
		);
		store.applyOpen(makeOpen(1, page));

		const resultEvent = toolResult(5, "call-1");
		store.applyLive(1, resultEvent);

		expect(store.sorted().map((it) => it.key)).toEqual(["main:1", "main:5"]);
	});

	it("applyCommit with an ack [\"main:9\", 12] for a provisional item sets its ordinal to 12 and moves through to the frame's through.", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: false,
			},
		);
		store.applyOpen(makeOpen(1, page, 5));

		const provisional = operatorMessage(9, "nine");
		store.applyLive(1, provisional);
		expect(store.items.get("main:9")?.ordinal).toBeNull();

		const commitFrame: CommitFrame = {
			gen: 1,
			through: 15,
			events: [],
			acks: [["main:9", 12]],
		};
		store.applyCommit(commitFrame);

		expect(store.items.get("main:9")?.ordinal).toBe(12);
		expect(store.through).toBe(15);
	});

	it("applyDone removes every item whose ordinal is still null, and unsaved equals the number removed.", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: false,
			},
		);
		store.applyOpen(makeOpen(1, page));

		store.applyLive(1, operatorMessage(2, "two"));
		store.applyLive(1, operatorMessage(3, "three"));
		expect(store.items.size).toBe(3);

		const doneFrame: DoneFrame = {
			gen: 1,
			through: 10,
			lost: 0,
		};
		store.applyDone(doneFrame);

		expect(store.sorted().map((it) => it.key)).toEqual(["main:1"]);
		expect(store.unsaved).toBe(2);
	});

	it("A live row a reconnect dropped and no stream replayed or saved counts as unsaved at done, once (#1334 L3).", () => {
		const store = new ThreadWindowStore();
		const page = makePage(1, [{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }], {
			lo: "main:1",
			hi: "main:1",
			hasBefore: false,
			hasAfter: false,
		});
		store.applyOpen(makeOpen(1, page));
		store.applyLive(1, operatorMessage(2, "two"));
		store.applyLive(1, operatorMessage(3, "three"));

		store.dropLive();
		// The new stream replays "three" from the process that still holds it; "two" died with the old one.
		store.applyLive(1, operatorMessage(3, "three"));
		store.applyCommit({ gen: 1, through: 12, events: [], acks: [["main:3", 3]] });
		store.applyDone({ gen: 1, through: 12, lost: 0 });

		expect(store.sorted().map((it) => it.key)).toEqual(["main:1", "main:3"]);
		expect(store.unsaved).toBe(1);
		store.applyDone({ gen: 1, through: 12, lost: 0 });
		expect(store.unsaved).toBe(1);
	});

	it("Frames whose gen differs from the store's are ignored: version is unchanged.", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{
				lo: "main:1",
				hi: "main:1",
				hasBefore: false,
				hasAfter: false,
			},
		);
		store.applyOpen(makeOpen(1, page));
		const currentVersion = store.getVersion();

		store.applyLive(2, operatorMessage(2, "two"));
		expect(store.getVersion()).toBe(currentVersion);

		store.applyCommit({
			gen: 2,
			through: 20,
			events: [],
			acks: [],
		});
		expect(store.getVersion()).toBe(currentVersion);

		store.applyDone({
			gen: 2,
			through: 20,
			lost: 0,
		});
		expect(store.getVersion()).toBe(currentVersion);
	});

	it("snapshot() keeps committed items only, at most SNAPSHOT_ITEMS, and hydrate(snapshot) on a fresh store gives the same sorted() keys and source \"cached\".", () => {
		const store = new ThreadWindowStore();
		const committedItems = Array.from({ length: SNAPSHOT_ITEMS + 10 }, (_, i) => ({
			key: `main:${i + 1}`,
			ordinal: i + 1,
			event: operatorMessage(i + 1, `msg-${i + 1}`),
		}));
		const page = makePage(1, committedItems, {
			lo: "main:1",
			hi: `main:${SNAPSHOT_ITEMS + 10}`,
			hasBefore: false,
			hasAfter: false,
		});
		store.applyOpen(makeOpen(1, page));

		// Add an uncommitted provisional item
		store.applyLive(1, operatorMessage(9999, "provisional"));

		const snap = store.snapshot();
		expect(snap).not.toBeNull();
		if (!snap) return;

		expect(snap.items.length).toBe(SNAPSHOT_ITEMS);
		expect(snap.items.every((it) => it.ordinal !== null)).toBe(true);
		expect(snap.items.some((it) => it.key === "main:9999")).toBe(false);

		const freshStore = new ThreadWindowStore();
		freshStore.hydrate(snap);

		expect(freshStore.sorted().map((it) => it.key)).toEqual(
			snap.items.map((it) => it.key),
		);
		expect(freshStore.source).toBe("cached");
	});

	it("applyOpen after hydrate replaces the cached items, and source becomes \"server\".", () => {
		const store = new ThreadWindowStore();
		const cachedItems = [
			{
				key: "main:1",
				ordinal: 1,
				event: operatorMessage(1, "cached 1"),
			},
		];
		const snapPage = makePage(1, cachedItems, {
			lo: "main:1",
			hi: "main:1",
			hasBefore: false,
			hasAfter: false,
		});
		const initialStore = new ThreadWindowStore();
		initialStore.applyOpen(makeOpen(1, snapPage));
		const snap = initialStore.snapshot();
		expect(snap).not.toBeNull();
		if (!snap) return;

		store.hydrate(snap);
		expect(store.source).toBe("cached");
		expect(store.sorted().map((it) => it.key)).toEqual(["main:1"]);

		const serverItems = [
			{
				key: "main:2",
				ordinal: 2,
				event: operatorMessage(2, "server 2"),
			},
			{
				key: "main:3",
				ordinal: 3,
				event: operatorMessage(3, "server 3"),
			},
		];
		const serverPage = makePage(1, serverItems, {
			lo: "main:2",
			hi: "main:3",
			hasBefore: true,
			hasAfter: false,
		});
		store.applyOpen(makeOpen(1, serverPage));

		expect(store.sorted().map((it) => it.key)).toEqual(["main:2", "main:3"]);
		expect(store.source).toBe("server");
	});

	it("LIVE_KEEP cap: while following and !hasAfter, live events past LIVE_KEEP + 100 drop oldest down to LIVE_KEEP", () => {
		const store = new ThreadWindowStore();
		const p1 = operatorMessage(1, "one");
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: p1 }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page));

		for (let i = 2; i <= LIVE_KEEP + 101; i++) {
			store.applyLive(1, operatorMessage(i, `msg-${i}`));
		}

		expect(store.items.size).toBe(LIVE_KEEP);
		expect(store.lo).toBe("main:102");
		expect(store.hasBefore).toBe(true);
		expect(store.trimmed).toBe(true);
	});

	it("the context counts move when items are dropped: stepsBefore, endsBefore, operatorsBefore, and agentBefore", () => {
		const store = new ThreadWindowStore();
		// Initial item is operator message seq 1
		const openPage = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "op-1") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, openPage));

		// Items 2..10: operator messages (total 10 operator messages dropped: seq 1..10)
		for (let i = 2; i <= 10; i++) {
			store.applyLive(1, operatorMessage(i, `op-${i}`));
		}

		// Item 11: agent_step with 2 tool calls and text "Working"
		const stepWith2Tools: CanonicalEvent = {
			kind: "agent_step",
			runId: RUN_ID,
			branchId: "main",
			path: [],
			seq: 11,
			label: null,
			text: "Working",
			toolCalls: [
				{ toolCallId: "call-1", name: "t1", args: {} },
				{ toolCallId: "call-2", name: "t2", args: {} },
			],
			ts: "2026-11-12T00:00:00Z",
		};
		store.applyLive(1, stepWith2Tools);

		// Item 12: harness_tool_call
		store.applyLive(1, harnessToolCall(12));

		// Item 13: error
		store.applyLive(1, errorEvent(13));

		// Item 14: another error
		store.applyLive(1, errorEvent(14));

		// Fill remaining items up to LIVE_KEEP + 101 with empty agent steps
		for (let i = 15; i <= LIVE_KEEP + 101; i++) {
			store.applyLive(1, {
				kind: "agent_step",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: i,
				label: null,
				text: "",
				toolCalls: [],
				ts: "2026-11-12T00:00:00Z",
			});
		}

		expect(store.items.size).toBe(LIVE_KEEP);
		expect(store.context.stepsBefore).toBe(3);
		expect(store.context.endsBefore).toBe(2);
		expect(store.context.operatorsBefore).toBe(10);
		expect(store.context.agentBefore).toBe(true);
		expect(store.state?.toolConnections).toEqual({ first: true });
	});

	it("a tool result anchored to a dropped call is dropped with it", () => {
		const store = new ThreadWindowStore();
		const step = agentStep(1, "call-drop-1");
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: step }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page));

		// Tool result anchored to call-drop-1
		const res = toolResult(450, "call-drop-1");
		store.applyLive(1, res);

		// Push past LIVE_KEEP + 100 so main:1 is trimmed
		for (let i = 2; i <= LIVE_KEEP + 101; i++) {
			if (i === 450) continue;
			store.applyLive(1, operatorMessage(i, `msg-${i}`));
		}

		expect(store.items.has("main:1")).toBe(false);
		expect(store.items.has("main:450")).toBe(false);
	});

	it("no trim when following is false, or when hasAfter is true", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page));
		store.following = false;

		for (let i = 2; i <= LIVE_KEEP + 101; i++) {
			store.applyLive(1, operatorMessage(i, `msg-${i}`));
		}

		expect(store.items.size).toBe(LIVE_KEEP + 101);
		expect(store.trimmed).toBe(false);

		const storeAfter = new ThreadWindowStore();
		const pageAfter = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: true },
		);
		storeAfter.applyOpen(makeOpen(1, pageAfter));

		for (let i = 2; i <= LIVE_KEEP + 101; i++) {
			storeAfter.applyLive(1, operatorMessage(i, `msg-${i}`));
		}

		expect(storeAfter.trimmed).toBe(false);
	});

	it("follow(false, true) with a loaded window sets hasAfter true and emits update; follow(false, false) changes nothing; follow(true, true) does not clear hasAfter", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page));

		store.follow(false, true);
		expect(store.following).toBe(false);
		expect(store.hasAfter).toBe(true);
		expect(store.change).toBe("update");

		const freshStore = new ThreadWindowStore();
		freshStore.applyOpen(makeOpen(1, page));
		freshStore.follow(false, false);
		expect(freshStore.following).toBe(false);
		expect(freshStore.hasAfter).toBe(false);

		store.follow(true, true);
		expect(store.following).toBe(true);
		expect(store.hasAfter).toBe(true);
	});

	it("gives a new delta for an event that arrives while the reader is away, so what is worked out from it is worked out again", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(
			makeOpen(
				1,
				makePage(
					1,
					[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
					{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
				),
			),
		);
		store.follow(false, true);
		const before = store.delta;
		expect(store.delta).toBe(before);

		const arrived = operatorMessage(2, "two");
		store.applyLive(1, arrived);
		expect(store.delta).not.toBe(before);
		expect(store.delta).toEqual([arrived]);
		expect(before).toEqual([]);
	});

	it("a before or replace page clears trimmed; an after page does not", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:5", ordinal: 5, event: operatorMessage(5, "five") }],
			{ lo: "main:5", hi: "main:5", hasBefore: true, hasAfter: true },
		);
		store.applyOpen(makeOpen(1, page));
		store.trimmed = true;

		const afterPage = makePage(
			1,
			[{ key: "main:6", ordinal: 6, event: operatorMessage(6, "six") }],
			{ lo: "main:5", hi: "main:6", hasBefore: true, hasAfter: false },
		);
		store.applyPage(afterPage, "after");
		expect(store.trimmed).toBe(true);

		const beforePage = makePage(
			1,
			[{ key: "main:4", ordinal: 4, event: operatorMessage(4, "four") }],
			{ lo: "main:4", hi: "main:6", hasBefore: false, hasAfter: false },
		);
		store.applyPage(beforePage, "before");
		expect(store.trimmed).toBe(false);

		store.trimmed = true;
		const replacePage = makePage(
			1,
			[{ key: "main:10", ordinal: 10, event: operatorMessage(10, "ten") }],
			{ lo: "main:10", hi: "main:10", hasBefore: false, hasAfter: false },
		);
		store.applyPage(replacePage, "replace");
		expect(store.trimmed).toBe(false);
	});

	it("snapshot() past SNAPSHOT_ITEMS returns the counts of the cut items in its context, and drops folded turns whose key was cut", () => {
		const store = new ThreadWindowStore();
		const items = Array.from({ length: SNAPSHOT_ITEMS + 20 }, (_, i) => ({
			key: `main:${i + 1}`,
			ordinal: i + 1,
			event: operatorMessage(i + 1, `msg-${i + 1}`),
		}));
		const page = makePage(1, items, {
			lo: "main:1",
			hi: `main:${SNAPSHOT_ITEMS + 20}`,
			hasBefore: false,
			hasAfter: false,
		});
		store.applyOpen(makeOpen(1, page));

		store.folded.set("main:5", {
			turnKey: "main:5",
			seconds: 1,
			steps: 1,
			failed: 0,
			hidden: 0,
		});
		store.folded.set(`main:${SNAPSHOT_ITEMS + 15}`, {
			turnKey: `main:${SNAPSHOT_ITEMS + 15}`,
			seconds: 2,
			steps: 2,
			failed: 0,
			hidden: 0,
		});

		const snap = store.snapshot();
		if (!snap) throw new Error("no snapshot");

		expect(snap.items.length).toBe(SNAPSHOT_ITEMS);
		expect(snap.context.operatorsBefore).toBe(20);
		expect(snap.folded.some((f) => f.turnKey === "main:5")).toBe(false);
		expect(snap.folded.some((f) => f.turnKey === `main:${SNAPSHOT_ITEMS + 15}`)).toBe(true);
	});

	it("sorted() reflects applyFull and a commit's acks right after them", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "initial") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page));

		const text = () => {
			const e = store.sorted()[0]?.event;
			return e?.kind === "operator_message" ? e.text : null;
		};
		expect(text()).toBe("initial");

		store.applyFull("main:1", operatorMessage(1, "updated"));
		expect(text()).toBe("updated");

		store.applyLive(1, operatorMessage(2, "two"));
		expect(store.sorted()[1]?.ordinal).toBeNull();

		store.applyCommit({
			gen: 1,
			through: 5,
			events: [],
			acks: [["main:2", 5]],
		});
		expect(store.sorted()[1]?.ordinal).toBe(5);
	});

	it("index immutability: read store.index, apply a live event that adds an index entry, and earlier array is unchanged while two events between reads copy once", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		const open = makeOpen(1, page);
		open.index.entries = [["main:1", "you", null, "one", "2026-11-12T00:00:00Z", null]];
		store.applyOpen(open);

		const read1 = store.index;
		const entries1 = read1?.entries;

		store.applyLive(1, agentStep(2));
		const read2 = store.index;

		expect(entries1?.length).toBe(1);
		expect(read2?.entries.length).toBe(2);
		expect(read2?.entries).not.toBe(entries1);

		store.applyLive(1, agentStep(3));
		store.applyLive(1, agentStep(4));
		const read3 = store.index;

		expect(read2?.entries.length).toBe(2);
		expect(read3?.entries.length).toBe(4);
	});

	it("the same event key arriving twice lands in delta once", () => {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "main:1", ordinal: 1, event: operatorMessage(1, "one") }],
			{ lo: "main:1", hi: "main:1", hasBefore: false, hasAfter: false },
		);
		store.applyOpen(makeOpen(1, page, 1));

		const step2 = agentStep(2);
		store.applyLive(1, step2);
		store.applyCommit({
			gen: 1,
			through: 5,
			events: [{ ordinal: 2, event: step2 }],
			acks: [],
		});

		expect(store.delta.filter((e) => e.seq === 2).length).toBe(1);
	});
});

describe("an answered ask stays answered", () => {
	const ASK = "00000000-0000-4000-8000-0000000000a1";
	const at = { runId: RUN_ID, branchId: "main", path: [] };
	const asked: CanonicalEvent = {
		...at,
		kind: "permission_ask",
		seq: 2,
		askId: ASK,
		title: "npm test",
		detail: "npm test",
		toolKind: null,
		ts: "2026-11-12T00:00:02Z",
	};
	const allowed: CanonicalEvent = {
		...at,
		kind: "permission_answer",
		seq: 3,
		askId: ASK,
		outcome: "approved",
		ts: "2026-11-12T00:00:03Z",
	};
	const one = { key: "main:1", ordinal: 1, event: operatorMessage(1, "one") };
	/** The window the server answers with while the ask still waits. */
	const waiting = (): OpenThread => {
		const open = makeOpen(
			1,
			makePage(1, [one, { key: "main:2", ordinal: 2, event: asked }], {
				lo: "main:1",
				hi: "main:2",
				hasBefore: false,
				hasAfter: false,
			}),
		);
		open.revision = 2;
		open.state = {
			...open.state,
			openAsks: overlayAsks(RUN_ID, [], [asked]),
		};
		return open;
	};
	const openAsks = (store: ThreadWindowStore) =>
		overlayAsks(RUN_ID, store.state?.openAsks ?? [], [
			...store.sorted().map((i) => i.event),
			...store.delta,
		]).map((a) => a.askId);

	it("when a new stream replays the ask after the window was opened again and the answer arrived", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(waiting());
		expect(openAsks(store)).toEqual([ASK]);
		store.applyLive(1, allowed);
		expect(openAsks(store)).toEqual([]);

		for (const event of [one.event, asked, allowed]) store.applyLive(1, event);

		expect(openAsks(store)).toEqual([]);
	});

	it("when the window that replaces this one was read before the answer arrived", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(waiting());
		const readBefore = waiting();
		store.applyLive(1, allowed);

		store.applyOpen(readBefore);

		expect(openAsks(store)).toEqual([]);
	});

	/** More arrivals than the store keeps, all past a window whose reader is scrolled up. */
	const flood = (store: ThreadWindowStore) => {
		store.follow(false, true);
		for (let seq = 10; seq < 2_110; seq++)
			store.applyLive(1, operatorMessage(seq, "more"));
		expect(store.delta.some((e) => e.seq === 10)).toBe(false);
		expect(store.delta.at(-1)?.seq).toBe(2_109);
	};

	/** The same window with the ask's own row above what it holds. */
	const rowOut = (): OpenThread => ({
		...waiting(),
		page: makePage(1, [one], {
			lo: "main:1",
			hi: "main:1",
			hasBefore: true,
			hasAfter: false,
		}),
	});

	it("when so much arrives after the answer that the store lets old arrivals go", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(rowOut());
		store.follow(false, true);
		store.applyLive(1, allowed);

		flood(store);

		expect(openAsks(store)).toEqual([]);
	});

	it("when a window read before the answer replaces this one, and as much arrives again", () => {
		const store = new ThreadWindowStore();
		store.applyOpen(waiting());
		const readBefore = waiting();
		store.follow(false, true);
		store.applyLive(1, allowed);
		flood(store);

		store.applyOpen(readBefore);
		flood(store);

		expect(openAsks(store)).toEqual([]);
	});

	it("and one still waiting stays open through as many arrivals", () => {
		const store = new ThreadWindowStore();
		const open = rowOut();
		store.applyOpen({ ...open, state: { ...open.state, openAsks: [] } });
		store.follow(false, true);
		store.applyLive(1, asked);

		flood(store);

		expect(openAsks(store)).toEqual([ASK]);
	});
});

describe("an event that arrives while the server's answer is on its way", () => {
	const row = (seq: number) => ({
		key: `main:${seq}`,
		ordinal: seq,
		event: operatorMessage(seq, `message ${seq}`),
	});
	const pageOf = (seqs: number[], hasAfter = false, hasBefore = false) =>
		makePage(1, seqs.map(row), {
			lo: `main:${seqs[0]}`,
			hi: `main:${seqs[seqs.length - 1]}`,
			hasBefore,
			hasAfter,
			revision: 3,
		});
	const openOf = (seqs: number[], hasAfter = false) =>
		makeOpen(1, pageOf(seqs, hasAfter), 3);
	/** A window at the end of a record of three; 4 then arrives stored and 5 only live. */
	const opened = (seqs = [1, 2, 3], hasAfter = false) => {
		const store = new ThreadWindowStore();
		store.applyOpen(openOf(seqs, hasAfter));
		return store;
	};
	const arrive = (store: ThreadWindowStore) => {
		store.applyCommit({
			gen: 1,
			through: 4,
			events: [{ ordinal: 4, event: row(4).event }],
			acks: [["main:4", 4]],
		});
		store.applyLive(1, row(5).event);
	};
	const shown = (store: ThreadWindowStore) =>
		store.sorted().map((i) => [i.key, i.ordinal]);
	const all = [
		["main:1", 1],
		["main:2", 2],
		["main:3", 3],
		["main:4", 4],
		["main:5", null],
	];

	it("stays when the window is opened again at the end", () => {
		const store = opened();
		arrive(store);
		store.applyOpen(openOf([1, 2, 3]));
		expect(shown(store)).toEqual(all);
		expect(store.delta.map((e) => e.seq)).toEqual([4, 5]);
	});

	it("stays when two opens answer one after the other", () => {
		const store = opened();
		arrive(store);
		store.applyOpen(openOf([1, 2, 3]));
		store.applyOpen(openOf([1, 2, 3]));
		expect(shown(store)).toEqual(all);
	});

	it("stays when a jump reads a page that reaches the end", () => {
		const store = opened();
		arrive(store);
		store.applyPage(pageOf([2, 3], false, true), "replace");
		expect(shown(store)).toEqual(all.slice(1));
	});

	it("is there when reading on reaches the end", () => {
		const store = opened([1, 2], true);
		arrive(store);
		expect(shown(store)).toEqual(all.slice(0, 2));
		store.applyPage(pageOf([3]), "after");
		expect(shown(store)).toEqual(all);
	});

	it("waits past a page that stops short of the end, and counts as new", () => {
		const store = opened();
		store.applyLive(1, row(4).event);
		store.applyOpen(openOf([1, 2], true));
		expect(shown(store)).toEqual(all.slice(0, 2));
		expect(store.newCount).toBe(1);
	});

	it("counts as new once when a later stream sends it again", () => {
		const store = opened([1, 2], true);
		arrive(store);
		arrive(store);
		expect(store.newCount).toBe(2);
	});

	it("keeps its entry when the index is read again", () => {
		const store = opened();
		arrive(store);
		store.applyIndex({
			gen: 1,
			revision: 3,
			total: 0,
			lost: 0,
			turns: [],
			entries: [],
		});
		expect(store.index?.entries.map((e) => e[0])).toEqual(["main:4", "main:5"]);
		expect(store.index?.total).toBe(2);
	});

	it("takes its place in the index by position, and once when it is sent again", () => {
		const store = opened();
		for (const seq of [7, 4, 6, 10, 5, 4, 10, 7])
			store.applyLive(1, row(seq).event);
		expect(store.index?.entries.map((e) => e[0])).toEqual([
			"main:4",
			"main:5",
			"main:6",
			"main:7",
			"main:10",
		]);
		// The three it opened with, and five new.
		expect(store.index?.total).toBe(3 + 5);
	});

	it("goes when the answer's revision covers it", () => {
		const store = opened();
		arrive(store);
		const open = openOf([1, 2, 3]);
		open.revision = 4;
		open.page = pageOf([3]);
		store.applyOpen(open);
		expect(shown(store)).toEqual([
			["main:3", 3],
			["main:5", null],
		]);
		expect(store.delta.map((e) => e.seq)).toEqual([5]);
	});

	it("goes when an ack says the open window already covered it", () => {
		const store = opened([3]);
		store.applyLive(1, row(2).event);
		expect(store.delta.map((e) => e.seq)).toEqual([2]);
		store.applyCommit({ gen: 1, through: 3, events: [], acks: [["main:2", 2]] });
		expect(store.delta).toEqual([]);
	});

	it("goes when the record was replaced meanwhile", () => {
		const store = opened();
		arrive(store);
		const page = pageOf([1]);
		page.gen = 2;
		store.applyOpen(makeOpen(2, page, 1));
		expect(shown(store)).toEqual([["main:1", 1]]);
	});

	it("does not come back after a reconnect dropped it unsaved", () => {
		const store = opened();
		store.applyLive(1, row(4).event);
		store.dropLive();
		store.applyOpen(openOf([1, 2, 3]));
		expect(shown(store)).toEqual(all.slice(0, 3));
	});
});

describe("the text an agent is still writing", () => {
	const THREAD = "00000000-0000-0000-0000-0000000000aa";
	const AT = "2026-11-12T00:00:05.000Z";
	const onRun = (e: CanonicalEvent): CanonicalEvent => ({ ...e, branchId: "run" });
	const reply = (
		seq: number,
		text: string,
		toolCallId?: string,
	): CanonicalEvent => ({
		kind: "agent_step",
		runId: RUN_ID,
		branchId: "run",
		path: [],
		seq,
		label: null,
		text,
		toolCalls: toolCallId
			? [{ toolCallId, name: "read_file", args: {} }]
			: [],
		ts: "2026-11-12T00:00:00Z",
	});
	const frame = (
		lane: "text" | "thought",
		text: string,
		seq: number,
	): TextFrame => ({ gen: 1, lane, text, seq, ts: AT });
	/** A window at the record's end holding the person's message as event 1. */
	function opened(hasAfter = false): ThreadWindowStore {
		const store = new ThreadWindowStore();
		const page = makePage(
			1,
			[{ key: "run:1", ordinal: 1, event: onRun(operatorMessage(1, "Hi")) }],
			{ lo: "run:1", hi: "run:1", hasBefore: false, hasAfter },
		);
		store.applyOpen(makeOpen(1, page));
		return store;
	}
	const shown = (store: ThreadWindowStore) =>
		[...store.sorted().map((i) => i.event), ...store.tailEvents(THREAD)].flatMap(
			(e) =>
				e.kind === "agent_step" || e.kind === "thought"
					? [`${e.kind} ${e.seq}: ${e.text}`]
					: [],
		);

	it("shows a text frame as the step that will carry it: the thread's run, its branch top, the frame's seq and time, no tool calls", () => {
		const store = opened();
		store.applyText(frame("text", "One.\n\n", 2));
		expect(store.tailEvents(THREAD)).toEqual([
			{
				kind: "agent_step",
				runId: THREAD,
				branchId: "run",
				path: [],
				seq: 2,
				label: null,
				ts: AT,
				text: "One.\n\n",
				toolCalls: [],
			},
		]);
		expect(store.change).toBe("append");
		expect(store.sorted().map((i) => i.key)).toEqual(["run:1"]);
	});

	it("replaces a lane's text with each frame, and shows thinking before the reply with the seq after it", () => {
		const store = opened();
		store.applyText(frame("text", "One.", 2));
		store.applyText(frame("thought", "Hm", 2));
		store.applyText(frame("text", "One. Two.", 2));
		expect(shown(store)).toEqual(["thought 2: Hm", "agent_step 3: One. Two."]);
	});

	it("moves a frame's seq past the window's last event when the frame expected an earlier one", () => {
		const store = opened();
		store.applyLive(1, reply(2, "Earlier"));
		store.applyLive(1, onRun(toolResult(3, "call-1")));
		store.applyText(frame("text", "Later", 2));
		expect(shown(store)).toEqual(["agent_step 2: Earlier", "agent_step 4: Later"]);
	});

	it("shows the reply once when its step arrives live: the step, and no tail", () => {
		const store = opened();
		store.applyText(frame("text", "One.\n\n", 2));
		store.applyLive(1, reply(2, "One.\n\nTwo."));
		expect(shown(store)).toEqual(["agent_step 2: One.\n\nTwo."]);
		expect(store.tailEvents(THREAD)).toEqual([]);
	});

	it("shows the reply once when its step arrives in a commit, as after a reload in the middle", () => {
		const store = opened();
		store.applyText(frame("text", "One.\n\n", 2));
		store.applyCommit({
			gen: 1,
			through: 2,
			events: [{ ordinal: 2, event: reply(2, "One.\n\nTwo.") }],
			acks: [["run:2", 2]],
		});
		expect(shown(store)).toEqual(["agent_step 2: One.\n\nTwo."]);
	});

	it("keeps the reply's tail when the thinking's event arrives, and the thinking's when a step with no text does", () => {
		const store = opened();
		store.applyText(frame("thought", "Hm", 2));
		store.applyText(frame("text", "One.", 3));
		store.applyLive(1, reply(2, "", "call-1"));
		expect(shown(store)).toEqual([
			"agent_step 2: ",
			"thought 3: Hm",
			"agent_step 4: One.",
		]);
		store.applyLive(1, {
			kind: "thought",
			runId: RUN_ID,
			branchId: "run",
			path: [],
			seq: 3,
			text: "Hm",
			ts: AT,
		});
		expect(shown(store)).toEqual([
			"agent_step 2: ",
			"thought 3: Hm",
			"agent_step 4: One.",
		]);
		expect(store.tailEvents(THREAD)).toHaveLength(1);
	});

	it("keeps the reply's tail when a step from before its frame is read late, in a commit", () => {
		const store = opened();
		store.applyText(frame("text", "Newer", 5));
		store.applyCommit({
			gen: 1,
			through: 2,
			events: [{ ordinal: 2, event: reply(2, "Older") }],
			acks: [["run:2", 2]],
		});
		expect(shown(store)).toEqual(["agent_step 2: Older", "agent_step 5: Newer"]);
	});

	it("keeps both tails when a sub-agent's step arrives", () => {
		const store = opened();
		store.applyText(frame("thought", "Hm", 2));
		store.applyText(frame("text", "One.", 3));
		store.applyLive(1, { ...reply(2, "Child words"), path: ["child"] });
		expect(
			store.tailEvents(THREAD).map((e) => [e.kind, e.seq, "text" in e && e.text]),
		).toEqual([
			["thought", 3, "Hm"],
			["agent_step", 4, "One."],
		]);
	});

	it("keeps the reply shown when the reader scrolls up while it is written, and shows it once when its step arrives", () => {
		const store = opened();
		store.applyText(frame("text", "One.\n\n", 2));
		store.follow(false, true);
		expect(shown(store)).toEqual(["agent_step 2: One.\n\n"]);

		store.applyText(frame("text", "One.\n\nTwo.\n\n", 2));
		expect(shown(store)).toEqual(["agent_step 2: One.\n\nTwo.\n\n"]);

		store.applyLive(1, reply(2, "One.\n\nTwo.\n\nThree."));
		expect(shown(store)).toEqual(["agent_step 2: One.\n\nTwo.\n\nThree."]);
		expect(store.tailEvents(THREAD)).toEqual([]);
		expect(store.sorted().map((i) => i.key)).toEqual(["run:1", "run:2"]);
	});

	it("leaves a later event out of a paused window, and from then on the tail and its step too", () => {
		const store = opened();
		store.follow(false, true);
		store.applyLive(1, onRun(toolResult(2, "call-1")));
		store.applyText(frame("text", "Later", 3));
		expect(store.tailEvents(THREAD)).toEqual([]);

		store.applyLive(1, reply(3, "Later on"));
		expect(store.sorted().map((i) => i.key)).toEqual(["run:1"]);
	});

	it("shows the reply once when a page read after a missed stream holds its step, and keeps a tail newer than the page", () => {
		const store = opened();
		store.applyText(frame("text", "One.\n\n", 2));
		const page = (text: string) =>
			makePage(
				1,
				[
					{ key: "run:1", ordinal: 1, event: onRun(operatorMessage(1, "Hi")) },
					{ key: "run:2", ordinal: 2, event: reply(2, text) },
				],
				{ lo: "run:1", hi: "run:2", hasBefore: false, hasAfter: false },
			);
		store.applyOpen(makeOpen(1, page("One.\n\nTwo.")));
		expect(shown(store)).toEqual(["agent_step 2: One.\n\nTwo."]);

		store.applyText(frame("text", "Next.", 5));
		store.applyOpen(makeOpen(1, page("One.\n\nTwo.")));
		expect(shown(store)).toEqual([
			"agent_step 2: One.\n\nTwo.",
			"agent_step 5: Next.",
		]);
	});

	it("drops every tail when the stream reconnects, when it ends, and for a frame of another generation", () => {
		const store = opened();
		store.applyText(frame("thought", "Hm", 2));
		store.applyText(frame("text", "One.", 3));
		expect(store.tailEvents(THREAD).map((e) => e.kind)).toEqual([
			"thought",
			"agent_step",
		]);
		store.dropText();
		expect(store.tailEvents(THREAD)).toEqual([]);
		expect(store.change).toBe("update");

		store.applyText(frame("thought", "Hm", 2));
		store.applyText(frame("text", "One.", 3));
		expect(store.tailEvents(THREAD).map((e) => e.kind)).toEqual([
			"thought",
			"agent_step",
		]);
		store.applyDone({ gen: 1, through: 1, lost: 0 });
		expect(store.tailEvents(THREAD)).toEqual([]);

		store.applyText({ ...frame("text", "Stale", 2), gen: 0 });
		expect(store.tailEvents(THREAD)).toEqual([]);
	});

	it("shows no tail in a window that stops before the record's end, and keeps it out of the snapshot", () => {
		const store = opened(true);
		store.applyText(frame("text", "One.", 2));
		expect(store.tailEvents(THREAD)).toEqual([]);

		const atEnd = opened();
		atEnd.applyText(frame("text", "One.", 2));
		expect(atEnd.snapshot()?.items.map((i) => i.key)).toEqual(["run:1"]);
	});
});
