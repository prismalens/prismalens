// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { describe, expect, it } from "vitest";
import { capped, needsWords, threadList } from "./thread-list.js";

const makeThread = (over: Partial<ThreadRow> = {}): ThreadRow =>
	({
		id: "t-1",
		title: "Thread 1",
		status: "completed",
		kind: "chat",
		origin: "local",
		schemaVersion: 1,
		createdAt: "2026-11-12T10:00:00.000Z",
		updatedAt: "2026-11-12T10:00:00.000Z",
		lastActivityAt: "2026-11-12T10:00:00.000Z",
		lastVisitedAt: "2026-11-12T10:00:00.000Z",
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		section: "active",
		...over,
	}) as ThreadRow;

const makeUnit = (
	threads: ThreadRow[],
	section: "needs" | "active" | "settled" = "active",
): ThreadUnit => ({
	section,
	threads,
});

describe("threadList (#1101 category 1, 561805422)", () => {
	it("puts what needs you first in Threads, asks before stops, and the rest by activity whoever started it", () => {
		const by = { id: "mine", title: "Mine", link: "/threads/mine", via: "agent" as const };
		const at = (h: string) => `2026-11-12T${h}:00:00.000Z`;
		const model = threadList(
			[
				makeThread({ id: "started", lastActivityAt: at("12"), startedBy: by, state: { status: "done" } }),
				makeThread({ id: "mine", lastActivityAt: at("11"), state: { status: "working" } }),
				makeThread({ id: "stopped-short", lastActivityAt: at("10"), state: { status: "interrupted" } }),
				makeThread({ id: "old-ask", lastActivityAt: at("07"), startedBy: by, state: { status: "approval" } }),
				makeThread({ id: "new-ask", lastActivityAt: at("08"), state: { status: "question" } }),
			].map((t) => makeUnit([t])),
		);

		expect(model.active.map((n) => n.id)).toEqual(["new-ask", "old-ask", "stopped-short", "started", "mine"]);
		expect(model.needs.map((n) => n.id)).toEqual(["new-ask", "old-ask", "stopped-short"]);
		expect(model.needsCount).toBe(3);
	});

	it("keeps pinned threads in the order they were pinned, whatever they need, and counts what they need", () => {
		const pin = (id: string, day: string, status: "done" | "question") =>
			makeUnit([makeThread({ id, pinnedAt: `2026-11-${day}T10:00:00.000Z`, state: { status } })]);
		const model = threadList([pin("second", "11", "question"), pin("first", "10", "done")]);

		expect(model.pinned.map((n) => n.id)).toEqual(["first", "second"]);
		expect(model.needs.map((n) => n.id)).toEqual(["second"]);
		expect(model.needsCount).toBe(1);
		expect(model.active).toEqual([]);
	});

	it("brings a settled thread that asks back into Threads and off the settled count", () => {
		const asks = makeThread({ id: "asks", section: "settled", state: { status: "question" } });
		const model = threadList([makeUnit([asks], "settled")], 1, 4);

		expect(model.active.map((n) => n.id)).toEqual(["asks"]);
		expect(model.settled).toEqual([]);
		expect(model.settledCount).toBe(3);
	});

	it("keeps the server's count past the loaded rows, less an ask this device just answered", () => {
		const ask = (id: string) => makeUnit([makeThread({ id, state: { status: "approval" } })], "needs");
		const model = threadList([ask("a"), ask("b")], 12, 0, (t, info) => (t.id === "a" ? { status: "working" } : info));

		expect(model.needs.map((n) => n.id)).toEqual(["b"]);
		expect(model.needsCount).toBe(11);
	});

	it("settled units in settled", () => {
		const settledThread = makeThread({
			id: "settled-1",
			title: "Settled Thread",
			settledAt: "2026-11-12T10:00:00.000Z",
			state: { status: "done" },
		});

		const model = threadList([makeUnit([settledThread], "settled")]);

		expect(model.settled.map((n) => n.id)).toEqual(["settled-1"]);
		expect(model.active.map((n) => n.id)).toEqual([]);
	});

	it("an incident's threads are rows of their own", () => {
		const a = makeThread({ id: "inc-a", lastActivityAt: "2026-11-12T10:00:00.000Z", state: { status: "working" } });
		const b = makeThread({ id: "inc-b", lastActivityAt: "2026-11-12T11:00:00.000Z", state: { status: "done" }, unseen: true });

		const model = threadList([makeUnit([a, b])]);

		expect(model.active.map((n) => n.id)).toEqual(["inc-b", "inc-a"]);
	});
});

describe("the one number for what needs you", () => {
	it("stops at 9+", () => {
		expect([1, 9, 10, 240].map(capped)).toEqual(["1", "9", "9+", "9+"]);
	});

	it("says what the number is made of", () => {
		expect(needsWords({ needsCount: 3, asksCount: 2 })).toBe("2 to answer, 1 needs a look");
		expect(needsWords({ needsCount: 2, asksCount: 0 })).toBe("2 need a look");
		expect(needsWords({ needsCount: 1, asksCount: 1 })).toBe("1 to answer");
	});

	it("takes the asks past what loaded from the server, less one answered here", () => {
		const asking = ["a", "b"].map((id) => makeUnit([makeThread({ id, state: { status: "question" } })], "needs"));
		const count = (model: ReturnType<typeof threadList>) => [model.asksCount, model.needsCount];
		expect(count(threadList(asking, 41, 0, undefined, 41))).toEqual([41, 41]);
		const answered = threadList(asking, 41, 0, (t, info) => (t.id === "a" ? { status: "working" } : info), 41);
		expect(count(answered)).toEqual([40, 40]);
		expect(count(threadList(asking))).toEqual([2, 2]);
	});
});
