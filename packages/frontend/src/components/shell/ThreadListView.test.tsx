// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk, ThreadRow, ThreadUnit } from "@prismalens/contracts";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { act, type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import { setListSearch } from "@/lib/list-search";
import { threadList } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { ThreadListView, type ThreadListViewProps } from "./ThreadListView";

const answer = vi.hoisted(() => vi.fn());
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: answer, isPending: false }),
	useAnsweredHere: () => [],
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const row = (
	id: string,
	status: string,
	min: number,
	over: Partial<ThreadRow> = {},
) =>
	({
		id,
		title: `Thread ${id}`,
		status: status === "failed" ? "failed" : "completed",
		kind: "chat",
		createdAt: ago(200),
		lastActivityAt: ago(min),
		lastVisitedAt: ago(min),
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		section: status === "done" ? "active" : "needs",
		state: { status },
		...over,
	}) as unknown as ThreadRow;
const listOf = (...rows: ThreadRow[]) =>
	threadList(
		rows.map((t): ThreadUnit => ({ section: t.section, threads: [t] })),
	);
const permission = (id: string): RowAskEntry => ({
	ask: {
		askId: `ask-${id}`,
		threadId: id,
		kind: "permission",
		requiresHost: false,
		source: { kind: "agent" },
		title: `Run ${id}`,
		openedAt: ago(1),
	} as unknown as PendingAsk,
	ended: false,
	accessLevel: null,
});
const asksFor = (...ids: string[]) =>
	new Map(ids.map((id) => [id, [permission(id)]]));

type Props = Partial<ThreadListViewProps> & Pick<ThreadListViewProps, "model">;
async function draw(first: Props) {
	let show: (p: Props) => void = () => {};
	function List() {
		const [props, setProps] = useState(first);
		show = setProps;
		return (
			<ThreadListView asks={new Map()} now={NOW} currentId={null} {...props} />
		);
	}
	const root = createRootRoute({ component: List });
	const router = createRouter({
		routeTree: root.addChildren([
			createRoute({ getParentRoute: () => root, path: "/" }),
			createRoute({ getParentRoute: () => root, path: "/threads/$id" }),
		]),
		history: createMemoryHistory({ initialEntries: ["/"] }),
	});
	await router.load();
	await renderWithApp(<RouterProvider router={router} />);
	return { router, again: (next: Props) => act(async () => show(next)) };
}

const q = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.querySelector<T>(`[data-testid="${id}"]`);
const rowsIn = (section: string) =>
	[
		...document.querySelectorAll(
			`[data-testid="thread-section-${section}"] [data-testid="thread-row"]`,
		),
	].map((r) => r.getAttribute("data-id"));
const press = (el: HTMLElement | null) => act(async () => el?.click());
/** Waits for `check` while code loads and draws by itself, as it does outside a test's `act`. */
async function until(check: () => void) {
	const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
	env.IS_REACT_ACT_ENVIRONMENT = false;
	try {
		await vi.waitFor(check, { timeout: 3000 });
	} finally {
		env.IS_REACT_ACT_ENVIRONMENT = true;
	}
	await act(async () => new Promise((r) => setTimeout(r, 20)));
}

beforeEach(() => {
	answer.mockReset();
	localStorage.clear();
	// happy-dom draws nothing, so every element that is in the page counts as seen.
	vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
		new DOMRect(0, 0, 10, 10),
	] as unknown as DOMRectList);
});
afterEach(() => {
	act(() => setListSearch(""));
	vi.restoreAllMocks();
});

describe("the list's sections", () => {
	const model = listOf(
		row("d1", "done", 1),
		row("f", "failed", 9, { unseen: true }),
		row("a", "approval", 20),
		row("p", "done", 50, { pinnedAt: ago(5) }),
		row("s", "done", 90, { settledAt: ago(80), section: "settled" }),
	);
	it("lists asks first, then other needs, then the newest, with pinned apart and Settled folded", async () => {
		await draw({ model });
		expect(rowsIn("pinned")).toEqual(["p"]);
		expect(rowsIn("threads")).toEqual(["a", "f", "d1"]);
		expect(rowsIn("settled")).toEqual([]);
		expect(q("thread-section-settled-count")?.textContent).toBe("1");
	});
	it("opens Settled, and keeps it open on the next visit", async () => {
		await draw({ model });
		await press(q("settled-toggle"));
		expect(rowsIn("settled")).toEqual(["s"]);
		expect(localStorage.getItem("pl.threads.shut")).toBe("[]");
	});
	it("says on a folded section's head how many inside wait for an answer", async () => {
		await draw({ model });
		await press(q("threads-toggle"));
		expect(rowsIn("threads")).toEqual([]);
		expect(q("thread-section-threads-count")?.textContent).toBe("1");
		expect(
			q("threads-toggle")
				?.querySelector('[role="img"]')
				?.getAttribute("aria-label"),
		).toBe("1 to answer");
	});
	it("shows 25 rows and says how many more there are, past what loaded too", async () => {
		const many = listOf(
			...Array.from({ length: 30 }, (_, i) => row(`t${i}`, "done", i + 1)),
		);
		const onMore = vi.fn();
		await draw({ model: many, total: 70, hasMore: true, onMore });
		await until(() => expect(rowsIn("threads")).toHaveLength(25));
		expect(q("threads-show-more")?.textContent).toBe("Show 45 more");
		expect(onMore).not.toHaveBeenCalled();
		await press(q("threads-show-more"));
		await until(() => expect(rowsIn("threads")).toHaveLength(30));
		expect(onMore).toHaveBeenCalled();
	});
});

describe("the bar", () => {
	it("counts what to answer and what to look at, past what loaded too, and stays when both are zero", async () => {
		const model = threadList(
			[
				{ section: "needs", threads: [row("a", "approval", 2)] },
				{
					section: "needs",
					threads: [row("f", "failed", 3, { unseen: true })],
				},
			] as ThreadUnit[],
			4,
		);
		const { again } = await draw({ model });
		expect(q("needs-bar-answer")?.textContent).toBe("1 to answer");
		expect(q("needs-bar-look")?.getAttribute("aria-label")).toBe(
			"3 need a look",
		);
		await again({ model: listOf(row("d", "done", 1)) });
		expect(q("needs-bar-answer")?.textContent).toBe("0 to answer");
		expect(q<HTMLButtonElement>("needs-bar-next")?.disabled).toBe(true);
	});
	it("Next opens the first ask beside its row, and opens a stopped thread itself", async () => {
		const model = listOf(
			row("a", "approval", 2),
			row("f", "failed", 3, { unseen: true }),
		);
		const { router } = await draw({ model, asks: asksFor("a") });
		await press(q("needs-bar-next"));
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		expect(q("row-ask-card")?.textContent).toContain("Run a");
		expect(router.state.location.pathname).toBe("/");
		await press(q("needs-bar-next"));
		await until(() =>
			expect(router.state.location.pathname).toBe("/threads/f"),
		);
	});
	it("brings the next ask once one is answered while Next runs", async () => {
		const a = row("a", "approval", 2);
		const b = row("b", "approval", 3);
		const { again } = await draw({
			model: listOf(a, b),
			asks: asksFor("a", "b"),
		});
		await press(q("needs-bar-next"));
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "y", bubbles: true }),
			);
		});
		await until(() =>
			expect(answer.mock.calls[0]?.[0]).toMatchObject({
				id: "a",
				answer: { decision: "approve" },
			}),
		);
		await again({
			model: listOf(row("a", "done", 0), b),
			asks: asksFor("b"),
		});
		await until(() =>
			expect(q("row-ask-card")?.textContent).toContain("Run b"),
		);
	});
});

describe("a row", () => {
	it("lets go of focus once its thread opens, so a letter typed there never answers its ask", async () => {
		const { router } = await draw({
			model: listOf(row("a", "approval", 1)),
			asks: asksFor("a"),
		});
		const link = document.querySelector<HTMLElement>('[data-id="a"]');
		await act(async () => link?.focus());
		expect(document.activeElement).toBe(link);
		await press(link);
		expect(router.state.location.pathname).toBe("/threads/a");
		expect(document.activeElement).toBe(document.body);
	});

	it("opens its thread on a click and no ask card", async () => {
		const { router } = await draw({
			model: listOf(row("a", "approval", 2)),
			asks: asksFor("a"),
		});
		await press(q("thread-row"));
		expect(router.state.location.pathname).toBe("/threads/a");
		expect(q("row-ask-card")).toBeNull();
	});

	it("says nothing about its ask when its thread opens, and says who answered once the ask is gone", async () => {
		const model = listOf(row("a", "approval", 2));
		const { again } = await draw({ model, asks: asksFor("a") });
		await again({ model, asks: asksFor("a"), currentId: "a" });
		expect(q("row-ask-elsewhere")).toBeNull();
		await again({ model, asks: new Map(), currentId: "a" });
		expect(q("row-ask-elsewhere")?.textContent).toBe(
			"Answered on another device",
		);
	});
});

describe("search in the list", () => {
	const model = listOf(
		row("a", "done", 1, {
			title: "Restart the pods",
			projectName: "acme/shop",
		}),
		row("b", "done", 2, { title: "Draft the notes" }),
		row("s", "done", 90, {
			title: "Old restart",
			settledAt: ago(80),
			section: "settled",
		}),
	);
	it("keeps the rows that hold every word, in any section, folded or not", async () => {
		await draw({ model });
		await act(async () => setListSearch("restart"));
		expect([rowsIn("threads"), rowsIn("settled")]).toEqual([["a"], ["s"]]);
		await act(async () => setListSearch("shop restart"));
		expect([rowsIn("threads"), rowsIn("settled")]).toEqual([["a"], []]);
	});
	it("asks for the threads not loaded yet, and says no thread matches only once all are", async () => {
		const onMore = vi.fn();
		const { again } = await draw({ model, hasMore: true, pages: 1, onMore });
		await act(async () => setListSearch("zebra"));
		expect(onMore).toHaveBeenCalledTimes(1);
		expect(q("list-search-none")?.textContent).toBe("Searching");
		await again({ model, hasMore: false, pages: 2, onMore });
		expect(q("list-search-none")?.textContent).toBe("No thread matches");
	});
});
