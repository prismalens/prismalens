// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import {
	Activity,
	act,
	createElement,
	Suspense,
	startTransition,
	useRef,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ThreadListModel, threadList } from "@/lib/thread-list";
import {
	RELEASE_MS,
	TOUCH_MS,
	useListHold,
	userMovedThreads,
} from "./use-list-hold";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const unit = (
	id: string,
	status: string,
	at: string,
	pinnedAt: string | null = null,
): ThreadUnit => ({
	section: "active",
	threads: [
		{
			id,
			title: id,
			status: "completed",
			kind: "chat",
			origin: "local",
			schemaVersion: 1,
			createdAt: at,
			updatedAt: at,
			lastActivityAt: at,
			lastVisitedAt: at,
			settledAt: null,
			unseen: false,
			latestText: null,
			projectName: null,
			titleSetBy: null,
			serviceName: null,
			section: "active",
			pinnedAt,
			state: { status },
		} as unknown as ThreadRow,
	],
});

const first = threadList([
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "working", "2026-11-12T10:00:00.000Z"),
]);
// b asks the reader something, which puts it on top.
const next = threadList([
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "question", "2026-11-12T10:00:00.000Z"),
]);

// The reader pinned b; c starts waiting on its own.
const third = threadList([
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "working", "2026-11-12T10:00:00.000Z", "2026-11-12T11:59:00.000Z"),
	unit("c", "question", "2026-11-12T09:00:00.000Z"),
]);
const firstWithC = threadList([
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "working", "2026-11-12T10:00:00.000Z"),
	unit("c", "working", "2026-11-12T09:00:00.000Z"),
]);
// d arrives, so the count of held moves changes.
const withD = threadList([
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "question", "2026-11-12T10:00:00.000Z"),
	unit("c", "working", "2026-11-12T09:00:00.000Z"),
	unit("d", "working", "2026-11-12T08:00:00.000Z"),
]);
// The next page brings an older thread; a newer one arrives on top at the same time.
const paged = threadList([
	unit("n", "working", "2026-11-12T11:45:00.000Z"),
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "working", "2026-11-12T10:00:00.000Z"),
	unit("old", "working", "2026-11-12T07:00:00.000Z"),
]);
// The next page of the same Show more.
const pagedTwice = threadList([
	unit("n", "working", "2026-11-12T11:45:00.000Z"),
	unit("a", "working", "2026-11-12T11:00:00.000Z"),
	unit("b", "working", "2026-11-12T10:00:00.000Z"),
	unit("old", "working", "2026-11-12T07:00:00.000Z"),
	unit("older", "working", "2026-11-12T06:00:00.000Z"),
]);
// b is answered after its move was applied.
const fourth = first;

let container: HTMLDivElement;
let root: Root;
let seen: {
	pinned: string[];
	active: string[];
	pending: number;
	update: () => void;
	expectMore: () => void;
	bring: (id: string) => void;
};

function Probe({
	model,
	loading = false,
}: {
	model: ThreadListModel;
	loading?: boolean;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const held = useListHold(ref, model);
	seen = {
		pinned: held.model.pinned.map((n) => n.id),
		active: held.model.active.map((n) => n.id),
		pending: held.pending,
		update: held.update,
		expectMore: held.expectMore,
		bring: held.bring,
	};
	if (loading) return createElement("p", null, "Loading");
	return createElement(
		"div",
		{ ref, "data-testid": "list" },
		createElement("button", { type: "button" }, "row"),
	);
}

const draw = (model: ThreadListModel, loading = false) =>
	act(async () => root.render(createElement(Probe, { model, loading })));
const list = () =>
	container.querySelector('[data-testid="list"]') as HTMLElement;
const pointer = (type: string, pointerType = "mouse") =>
	act(async () => {
		list().dispatchEvent(new PointerEvent(type, { pointerType }));
	});

beforeEach(() => {
	vi.useFakeTimers({ now: Date.parse("2026-11-12T12:00:00.000Z") });
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
});

describe("useListHold keeps the list still while the reader is in it (#1247 D25)", () => {
	it("moves rows at once when nobody is in the list", async () => {
		await draw(first);
		await draw(next);
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
	});

	it("holds both moves while the pointer is over the list, then applies them 600 ms after it leaves", async () => {
		await draw(first);
		await pointer("pointerenter");
		await draw(next);
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
		await pointer("pointerleave");
		await act(async () => vi.advanceTimersByTime(RELEASE_MS - 1));
		expect(seen.active).toEqual(["a", "b"]);
		await act(async () => vi.advanceTimersByTime(1));
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
	});

	it("brings in the one row Next goes to, and holds the rest", async () => {
		const arrived = threadList([
			unit("a", "working", "2026-11-12T11:00:00.000Z"),
			unit("b", "working", "2026-11-12T11:30:00.000Z"),
			unit("new", "question", "2026-11-12T11:45:00.000Z"),
			unit("other", "question", "2026-11-12T11:40:00.000Z"),
		]);
		await draw(first);
		await pointer("pointerenter");
		await draw(arrived);
		expect(seen.active).toEqual(["a", "b"]);
		await act(async () => seen.bring("new"));
		expect(seen.active).toEqual(["new", "a", "b"]);
	});

	it("holds while focus is inside the list, after the pointer has gone", async () => {
		await draw(first);
		(list().querySelector("button") as HTMLButtonElement).focus();
		await draw(next);
		await pointer("pointerleave");
		await act(async () => vi.advanceTimersByTime(RELEASE_MS * 3));
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
	});

	it("holds for 2 s after a touch, then applies the move", async () => {
		await draw(first);
		await pointer("pointerenter", "touch");
		await draw(next);
		expect(seen.active).toEqual(["a", "b"]);
		await pointer("pointerleave", "touch");
		await act(async () => vi.advanceTimersByTime(TOUCH_MS - RELEASE_MS));
		expect(seen.active).toEqual(["a", "b"]);
		await act(async () => vi.advanceTimersByTime(TOUCH_MS));
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
	});

	it("applies held moves on Update while the pointer stays, and holds from there", async () => {
		await draw(first);
		await pointer("pointerenter");
		await draw(next);
		await act(async () => seen.update());
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
		await draw(fourth);
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 2 });
	});

	it("applies only the move the reader caused (pin, archive); another thread's move still waits", async () => {
		await draw(firstWithC);
		await pointer("pointerenter");
		userMovedThreads(["b"]);
		await draw(third);
		expect(seen).toMatchObject({
			pinned: ["b"],
			active: ["a", "c"],
			pending: 2,
		});
	});

	it("holds a list that mounts after a loading render", async () => {
		await draw(first, true);
		await draw(first);
		await pointer("pointerenter");
		await draw(next);
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
		await pointer("pointerleave");
		await act(async () => vi.advanceTimersByTime(RELEASE_MS));
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
	});

	it("keeps the release 600 ms after the reader left though more moves arrive meanwhile", async () => {
		await draw(firstWithC);
		await pointer("pointerenter");
		await draw(next);
		await pointer("pointerleave");
		await act(async () => vi.advanceTimersByTime(RELEASE_MS - 100));
		await draw(withD);
		expect(seen.active).toEqual(["a", "b", "c"]);
		expect(seen.pending).toBe(3);
		await act(async () => vi.advanceTimersByTime(100));
		expect(seen).toMatchObject({
			active: ["b", "a", "c", "d"],
			pending: 0,
		});
	});

	it("applies the held moves 600 ms after the list is shown again, when it was hidden under the pointer", async () => {
		const tree = (mode: "visible" | "hidden", model: ThreadListModel) =>
			act(async () =>
				root.render(
					<Activity mode={mode}>
						<Probe model={model} />
					</Activity>,
				),
			);
		await tree("visible", first);
		await pointer("pointerenter");
		await tree("visible", next);
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
		await tree("hidden", next);
		await act(async () => vi.advanceTimersByTime(RELEASE_MS * 3));
		await tree("visible", next);
		await act(async () => vi.advanceTimersByTime(RELEASE_MS - 1));
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
		await act(async () => vi.advanceTimersByTime(1));
		expect(seen).toMatchObject({ active: ["b", "a"], pending: 0 });
	});

	it("holds from what was on screen, not from a render React set aside", async () => {
		let resume = () => {};
		const gate = new Promise<void>((r) => {
			resume = r;
		});
		let waiting = false;
		function Gate() {
			if (waiting) throw gate;
			return null;
		}
		const tree = (model: ThreadListModel) =>
			createElement(
				Suspense,
				{ fallback: null },
				createElement(Probe, { model }),
				createElement(Gate),
			);
		await act(async () => root.render(tree(first)));
		// The new list renders inside a transition that suspends: the screen keeps the first.
		waiting = true;
		await act(async () => startTransition(() => root.render(tree(next))));
		await pointer("pointerenter");
		waiting = false;
		await act(async () => {
			resume();
			await gate;
		});
		await act(async () => root.render(tree(next)));
		expect(seen).toMatchObject({ active: ["a", "b"], pending: 2 });
	});
	it("shows the rows the reader asked for (Show more) below the held ones, and holds a new arrival on top", async () => {
		await draw(first);
		await pointer("pointerenter");
		await act(async () => seen.expectMore());
		await draw(paged);
		expect(seen).toMatchObject({
			active: ["a", "b", "old"],
			pending: 1,
		});
	});
	it("shows the rows Show more asked for when their page lands after 5 s on a slow link (#1193 bar 17.5)", async () => {
		await draw(first);
		await pointer("pointerenter");
		await act(async () => seen.expectMore());
		await act(async () => vi.advanceTimersByTime(8_000));
		await draw(paged);
		expect(seen).toMatchObject({
			active: ["a", "b", "old"],
			pending: 1,
		});
	});
	it("keeps joining every page one Show more asked for, the second landing after the first (#1193 bar 17.5)", async () => {
		await draw(first);
		await pointer("pointerenter");
		await act(async () => seen.expectMore());
		await draw(paged);
		await act(async () => vi.advanceTimersByTime(8_000));
		await draw(pagedTwice);
		expect(seen).toMatchObject({
			active: ["a", "b", "old", "older"],
			pending: 1,
		});
	});
	it("keeps the reader's exemption until their move reaches the list, though the list draws first", async () => {
		await draw(firstWithC);
		await pointer("pointerenter");
		userMovedThreads(["b"]);
		// The list redraws before the pin or archive has reached the live model.
		await draw(firstWithC);
		await draw(third);
		expect(seen).toMatchObject({
			pinned: ["b"],
			active: ["a", "c"],
			pending: 2,
		});
	});
	it("holds a later move of a thread whose own move landed while nobody was in the list", async () => {
		await draw(firstWithC);
		userMovedThreads(["b"]);
		await draw(third);
		await act(async () => vi.advanceTimersByTime(20_000));
		await pointer("pointerenter");
		await draw(firstWithC);
		expect(seen).toMatchObject({
			pinned: ["b"],
			active: ["c", "a"],
			pending: 3,
		});
	});
});
