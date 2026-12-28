// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow } from "@prismalens/wire";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { renderHookWithAppSync } from "@/test/render";
import { openRow, useKeptRow, withKeptRow } from "./open-row";
import { threadList } from "./thread-list";

const row = (id: string, hour: string, over: Partial<ThreadRow> = {}) =>
	({
		id,
		title: id,
		status: "completed",
		createdAt: "2026-11-12T01:00:00.000Z",
		updatedAt: "2026-11-12T01:00:00.000Z",
		lastActivityAt: `2026-11-12T${hour}:00:00.000Z`,
		settledAt: null,
		pinnedAt: null,
		section: "active",
		state: { status: "done" },
		...over,
	}) as ThreadRow;
const list = (...rows: ThreadRow[]) =>
	threadList(
		rows.map((t) => ({ section: t.section ?? "active", threads: [t] })),
		undefined,
		1,
	);
const shape = (m: ReturnType<typeof list>) => ({
	pinned: m.pinned.map((n) => n.id),
	active: m.active.map((n) => n.id),
	settled: m.settled.map((n) => n.id),
});
const settledB = row("b", "09", {
	section: "settled",
	settledAt: "2026-11-12T12:00:00.000Z",
});

/** A fresh host, and the row its list reads now. */
function aHost() {
	const queryClient = new QueryClient();
	return {
		host: queryClient,
		keptRow: () =>
			renderHookWithAppSync(useKeptRow, { queryClient }).result.current,
	};
}

describe("the open thread's row once it is settled", () => {
	it("moves to the pinned ones when the person pins it, and back when they unpin it", () => {
		const { host, keptRow } = aHost();
		const others = [
			row("a", "10"),
			row("p", "08", { pinnedAt: "2026-11-01T10:00:00.000Z" }),
		];
		const drawn = (pinnedAt: string | null) => {
			const now = { ...settledB, pinnedAt };
			act(() => openRow.settled(host, "b", now));
			return shape(withKeptRow(list(...others, now), keptRow()));
		};
		openRow.stands(host, row("b", "09"));
		expect(drawn(null)).toEqual({
			pinned: ["p"],
			active: ["a", "b"],
			settled: [],
		});
		expect(drawn("2026-11-12T13:00:00.000Z")).toEqual({
			pinned: ["p", "b"],
			active: ["a"],
			settled: [],
		});
		expect(drawn(null)).toEqual({
			pinned: ["p"],
			active: ["a", "b"],
			settled: [],
		});
	});

	it("stays where it stood in Threads, and leaves the Settled count alone", () => {
		const live = list(row("a", "10"), row("c", "08"), settledB);
		const kept = withKeptRow(live, row("b", "09"));
		expect(shape(kept)).toEqual({
			pinned: [],
			active: ["a", "b", "c"],
			settled: [],
		});
		expect(kept.settledCount).toBe(live.settledCount);
		expect(kept.active[1]?.thread.section).toBe("settled");
	});

	it("stays among the pinned ones in the order they were pinned", () => {
		const pin = (day: string) => ({ pinnedAt: `2026-11-${day}T10:00:00.000Z` });
		const kept = withKeptRow(
			list(row("a", "10", pin("01")), row("c", "08", pin("03")), settledB),
			row("b", "09", pin("02")),
		);
		expect(shape(kept)).toEqual({
			pinned: ["a", "b", "c"],
			active: [],
			settled: [],
		});
	});

	it("is drawn though the loaded pages of Settled do not hold it", () => {
		const kept = withKeptRow(list(row("a", "10")), row("b", "11"));
		expect(shape(kept).active).toEqual(["b", "a"]);
	});

	it("changes nothing once the person left it, or while the list still has it in Threads", () => {
		const live = list(row("a", "10"), settledB);
		expect(withKeptRow(live, null)).toBe(live);
		const early = list(row("b", "09"));
		expect(withKeptRow(early, row("b", "09"))).toBe(early);
	});
});
