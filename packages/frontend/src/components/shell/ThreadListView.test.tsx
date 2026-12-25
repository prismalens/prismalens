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
import { PHONE } from "@/hooks/use-media-query";
import { setListSearch } from "@/lib/list-search";
import { threadList } from "@/lib/thread-list";
import { renderWithApp } from "@/test/render";
import { waitForUi } from "@/test/wait-for-ui";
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

let leave: () => Promise<void> | void = () => {};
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
	({ unmount: leave } = await renderWithApp(
		<RouterProvider router={router} />,
	));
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
		await leave();
		await draw({ model });
		expect(rowsIn("settled")).toEqual(["s"]);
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
	it("counts answers from the server past what loaded, never as threads to look at", async () => {
		const units = [
			{ section: "needs", threads: [row("a", "approval", 2)] },
		] as ThreadUnit[];
		await draw({ model: threadList(units, 41, 0, undefined, 40) });
		expect(q("needs-bar-answer")?.getAttribute("aria-label")).toBe(
			"40 to answer",
		);
		expect(q("needs-bar-look")?.getAttribute("aria-label")).toBe(
			"1 needs a look",
		);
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
	it("Next opens the thread itself for an ask whose row a filter leaves out", async () => {
		const model = listOf(row("a", "approval", 2), row("b", "done", 3));
		const { router } = await draw({
			model,
			asks: asksFor("a"),
			filter: (n) => n.id === "b",
		});
		expect(rowsIn("threads")).toEqual(["b"]);
		await press(q("needs-bar-next"));
		await until(() =>
			expect(router.state.location.pathname).toBe("/threads/a"),
		);
		expect(q("row-ask-card")).toBeNull();
	});
	it("stays on the page when the ask after an answered one is on a row the list leaves out", async () => {
		const a = row("a", "approval", 2);
		const b = row("b", "approval", 3);
		const filter = (n: { id: string }) => n.id === "a";
		const { again, router } = await draw({
			model: listOf(a, b),
			asks: asksFor("a", "b"),
			filter,
		});
		await press(q("needs-bar-next"));
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		await armed();
		await act(async () => {
			document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "y", bubbles: true }),
			);
		});
		await until(() => expect(answer.mock.calls).toHaveLength(1));
		await again({
			model: listOf(row("a", "done", 0), b),
			asks: asksFor("b"),
			filter,
		});
		await until(() => expect(q("row-ask-card")).toBeNull());
		// Past the 700 ms pause before the next ask and the 80 ms it takes to open.
		await act(async () => new Promise((r) => setTimeout(r, 900)));
		expect(router.state.location.pathname).toBe("/");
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
		await armed();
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

describe("Next, past what is drawn", () => {
	const asking = Array.from({ length: 26 }, (_, i) =>
		row(`n${i}`, "approval", i + 1),
	);
	const ids = asking.map((t) => t.id);

	it("draws the 26th ask's row, past the 25 shown, and opens its card", async () => {
		await draw({ model: listOf(...asking), asks: asksFor(...ids) });
		await until(() => expect(rowsIn("threads")).toHaveLength(25));
		for (const _ of ids) await press(q("needs-bar-next"));
		await until(() =>
			expect(q("row-ask-card")?.textContent).toContain("Run n25"),
		);
		expect(rowsIn("threads")).toEqual(ids);
	});

	it("asks for the row of a question the held list keeps out, then opens it", async () => {
		const model = listOf(row("a", "done", 1));
		const live = listOf(row("new", "approval", 0), row("a", "done", 1));
		const onBring = vi.fn();
		const { again } = await draw({
			model: { ...model, needs: live.needs, needsCount: 1 },
			asks: asksFor("new"),
			onBring,
		});
		await press(q("needs-bar-next"));
		expect(onBring.mock.calls).toEqual([["new"]]);
		await again({ model: live, asks: asksFor("new"), onBring });
		await until(() =>
			expect(q("row-ask-card")?.textContent).toContain("Run new"),
		);
	});
});

describe("Next, once the reader has gone elsewhere", () => {
	const b = row("b", "approval", 3);
	const field = document.createElement("textarea");
	afterEach(() => field.remove());

	it.each([
		["another thread is open", "c"],
		["they type in the thread already open", null],
	])(
		"opens no further ask and takes no focus when %s",
		async (_, currentId) => {
			const { again } = await draw({
				model: listOf(row("a", "approval", 2), b),
				asks: asksFor("a", "b"),
			});
			await press(q("needs-bar-next"));
			await until(() => expect(q("row-ask-card")).not.toBeNull());
			await armed();
			await key("y");
			expect(answer).toHaveBeenCalledTimes(1);
			const rest = {
				model: listOf(row("a", "done", 0), b),
				asks: asksFor("b"),
			};
			await again(rest);
			document.body.append(field);
			await act(async () => field.focus());
			await again({ ...rest, currentId });
			await act(async () => new Promise((r) => setTimeout(r, 850)));
			expect(q("row-ask-card")).toBeNull();
			expect(document.activeElement).toBe(field);
		},
		// It waits out both the card's arming and the pause before the next ask.
		10_000,
	);

	it("takes no focus from a field entered as the next card was about to open", async () => {
		const { again } = await draw({
			model: listOf(row("a", "approval", 2), b),
			asks: asksFor("a", "b"),
		});
		await press(q("needs-bar-next"));
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		await armed();
		await key("y");
		await again({
			model: listOf(row("a", "done", 0), b),
			asks: asksFor("b"),
		});
		document.body.append(field);
		// The next ask is picked after a pause and opens 80 ms later; the field is entered in between.
		const timers = vi.spyOn(globalThis, "setTimeout");
		await act(async () => {
			while (!timers.mock.calls.some((c) => c[1] === 80))
				await new Promise((r) => setTimeout(r, 5));
			field.focus();
			await new Promise((r) => setTimeout(r, 200));
		});
		expect(document.activeElement).toBe(field);
		expect(q("row-ask-card")).toBeNull();
	}, 10_000);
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
		await key(" ");
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		await armed();
		await press(link);
		expect(router.state.location.pathname).toBe("/threads/a");
		expect(document.activeElement).toBe(document.body);
		await key("y");
		expect(q("row-ask-card")).toBeNull();
		expect(answer).not.toHaveBeenCalled();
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

/** A row's mark, its words' strength and its one time. */
const look = (id: string) => {
	const link = document.querySelector<HTMLElement>(`a[data-id="${id}"]`);
	const wrap = link?.closest<HTMLElement>("[data-row]");
	const tone = ["text-text-1", "text-text-2", "text-text-3"].find((c) =>
		link?.classList.contains(c),
	);
	return {
		tone: link?.classList.contains("font-medium") ? `${tone} bold` : tone,
		dim: !!wrap?.querySelector('[data-fact="status"] .grayscale'),
		time: wrap?.querySelector('[data-testid="row-age"]')?.textContent,
	};
};
const key = (k: string, el: Element | null = document.activeElement) =>
	act(async () => {
		el?.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
	});

const enter = async (el: Element | null | undefined, repeat = false) => {
	const e = new KeyboardEvent("keydown", {
		key: "Enter",
		bubbles: true,
		cancelable: true,
		repeat,
	});
	await act(async () => {
		el?.dispatchEvent(e);
	});
	return e;
};

/** Past the moment in which a card that just appeared takes no press or key. */
const armed = () => act(async () => new Promise((r) => setTimeout(r, 450)));

describe("how a row reads", () => {
	it.each([
		["approval", "Approval needed"],
		["question", "Question"],
		["failed", "Failed"],
		["blocked", "Blocked"],
		["working", "Working"],
		["done", "Done"],
	])("draws one status mark on a %s row", async (status, word) => {
		await draw({ model: listOf(row("a", status, 1, { unseen: true })) });
		const marks = [
			...document.querySelectorAll('[data-row="a"] [data-fact="status"]'),
		];
		expect(
			marks.map((m) => [
				m.getAttribute("aria-label"),
				m.querySelectorAll("svg").length,
			]),
		).toEqual([[word, 1]]);
	});

	it("is bold when it needs you, strong when unread, quieter while working and dim, mark too, once read; its time is the wait, the run or the reset", async () => {
		await draw({
			model: listOf(
				row("ask", "approval", 20),
				row("unread", "done", 9, { unseen: true }),
				row("run", "working", 3, {
					status: "running",
					startedAt: ago(34),
					section: "working",
				} as Partial<ThreadRow>),
				row("read", "done", 180),
				row("limit", "limited", 4, {
					limit: { resetsAt: ago(-120) },
					section: "active",
				} as unknown as Partial<ThreadRow>),
			),
			currentId: null,
		});
		expect(look("ask")).toEqual({
			tone: "text-text-1 bold",
			dim: false,
			time: "20m",
		});
		expect(look("unread")).toEqual({
			tone: "text-text-1",
			dim: false,
			time: "9m",
		});
		expect(look("run")).toEqual({
			tone: "text-text-2",
			dim: false,
			time: "34m",
		});
		expect(look("read")).toEqual({
			tone: "text-text-3",
			dim: true,
			time: "3h",
		});
		expect(look("limit").time).toBe("in 2h");
	});

	it("marks a pin, who started it unless an agent did, and its agent, and prints no question", async () => {
		const model = listOf(
			row("a", "question", 1, {
				harness: "codex",
				latestText: "Which region?",
				startedBy: { id: "s1", title: "Nightly check", via: "fork" },
			} as Partial<ThreadRow>),
			row("b", "done", 2, {
				pinnedAt: ago(1),
				startedBy: { id: "a", title: "Thread a", via: "agent" },
			} as Partial<ThreadRow>),
		);
		await draw({ model, asks: asksFor("a") });
		const marks = (id: string) =>
			[
				...(document
					.querySelector(`[data-row="${id}"]`)
					?.querySelectorAll(
						'[aria-label="Pinned"],[data-testid="mark-started-by"],[data-testid="row-badge-agent"]',
					) ?? []),
			].map((m) => m.getAttribute("aria-label") ?? m.textContent);
		expect(marks("a")).toEqual(["Forked from Nightly check", "Codex"]);
		expect(marks("b")).toEqual(["Pinned"]);
		expect(document.querySelector('[data-row="a"]')?.textContent).not.toContain(
			"Which region?",
		);
	});

	it("fills the open thread's row, and rings the row whose ask is being answered", async () => {
		await draw({
			model: listOf(row("a", "approval", 1), row("b", "done", 2)),
			asks: asksFor("a"),
			currentId: "b",
		});
		const wrap = (id: string) =>
			document.querySelector(`[data-row="${id}"]`)?.classList;
		expect(wrap("b")?.contains("bg-row-selected")).toBe(true);
		expect(wrap("a")?.contains("ring-accent")).toBe(false);
		await key(" ", document.querySelector('a[data-id="a"]'));
		expect(wrap("a")?.contains("ring-accent")).toBe(true);
		expect(wrap("a")?.contains("bg-row-selected")).toBe(false);
	});

	it("walks with the arrows, and says so when there is no thread or none the filter keeps", async () => {
		const model = listOf(row("a", "done", 1), row("b", "done", 2));
		const { again } = await draw({ model });
		const at = () => document.activeElement?.getAttribute("data-id");
		await act(async () =>
			document.querySelector<HTMLElement>('a[data-id="a"]')?.focus(),
		);
		await key("ArrowDown");
		expect(at()).toBe("b");
		await key("ArrowUp");
		expect(at()).toBe("a");
		await again({ model, filter: () => false });
		expect(q("threads-empty")?.textContent).toBe("No threads match");
		await again({ model: listOf() });
		expect(q("threads-empty")?.textContent).toBe("No threads yet");
	});
});

describe("a row's ask card", () => {
	const wide = (id: string, over: object) =>
		new Map([
			[
				id,
				[
					{
						...permission(id),
						ask: { ...permission(id).ask, ...over } as unknown as PendingAsk,
					},
				],
			],
		]);
	const a = row("a", "approval", 2, { projectName: "acme/shop" });

	it("names the thread, who asks, how many wait and the exact command; the first Y only shows it and the second answers", async () => {
		const [one] = [
			...wide("a", {
				source: { kind: "subagent", title: "Tester" },
				title: "Restart the pods",
				permission: { options: [], command: "kubectl rollout restart" },
				openedAt: ago(4),
			}).values(),
		];
		await draw({
			model: listOf(a),
			asks: new Map([["a", [...(one ?? []), permission("a")]]]),
		});
		const link = document.querySelector<HTMLElement>('a[data-id="a"]');
		await act(async () => link?.focus());
		await key("y");
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		expect(answer).not.toHaveBeenCalled();
		const says = q("row-ask-card")?.textContent;
		expect(says).toContain("Thread a · acme/shop");
		expect(says).toContain("Tester asks");
		expect(q("row-ask-count")?.textContent).toBe("1 of 2");
		expect(says).toContain("4m");
		expect(says).toContain("Restart the pods");
		expect(q("row-ask-subject")?.textContent).toBe("kubectl rollout restart");
		await armed();
		await key("y", link);
		expect(answer.mock.calls[0]?.[0]).toMatchObject({
			id: "a",
			answer: { decision: "approve" },
		});
	});

	it("drops a press that lands as it opens, and takes one after", async () => {
		await draw({ model: listOf(a), asks: asksFor("a") });
		await key(" ", document.querySelector('a[data-id="a"]'));
		const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
		env.IS_REACT_ACT_ENVIRONMENT = false;
		await vi.waitFor(() => expect(q("row-ask-approve")).not.toBeNull());
		q("row-ask-approve")?.click();
		expect(answer).not.toHaveBeenCalled();
		await new Promise((r) => setTimeout(r, 450));
		q("row-ask-approve")?.click();
		expect(answer).toHaveBeenCalledTimes(1);
		env.IS_REACT_ACT_ENVIRONMENT = true;
	});

	const point = (el: Element | null) =>
		act(async () => {
			el?.dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					pointerType: "mouse",
					relatedTarget: document.body,
				}),
			);
		});

	it("opened by the pointer, ignores a Y typed as it appears, and answers one typed after", async () => {
		await draw({ model: listOf(a), asks: asksFor("a") });
		await point(document.querySelector('a[data-id="a"]'));
		await waitForUi(() => expect(q("row-ask-card")).not.toBeNull());
		await key("y", document.body);
		expect(answer).not.toHaveBeenCalled();
		await armed();
		await key("y", document.body);
		expect(answer).toHaveBeenCalledTimes(1);
		expect(answer.mock.calls[0]?.[0]).toMatchObject({
			id: "a",
			answer: { decision: "approve" },
		});
	});

	it("never answers from a key held down since before the card opened", async () => {
		await draw({ model: listOf(a), asks: asksFor("a") });
		const link = document.querySelector('a[data-id="a"]');
		await key("y", link);
		await until(() => expect(q("row-ask-card")).not.toBeNull());
		await armed();
		await act(async () => {
			link?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "y", bubbles: true, repeat: true }),
			);
		});
		expect(answer).not.toHaveBeenCalled();
	});

	const question = (multiSelect: boolean) =>
		wide("a", {
			// What is ticked is kept by ask, so each test asks its own.
			askId: `ask-${multiSelect}`,
			kind: "question",
			title: "Which region?",
			questions: [
				{
					id: "q1",
					question: "Which region?",
					multiSelect,
					allowOther: true,
					options: [
						{ id: "o1", label: "Mumbai" },
						{ id: "o2", label: "Oregon" },
					],
				},
			],
		});
	const asking = listOf(row("a", "question", 2));

	it("takes a question's number key as the answer, or several and Enter where more than one may be picked", async () => {
		await draw({ model: asking, asks: question(false) });
		const link = () => document.querySelector('a[data-id="a"]');
		await key(" ", link());
		await until(() => expect(q("row-ask-option")).not.toBeNull());
		await armed();
		await key("2", link());
		expect(answer.mock.calls[0]?.[0].answer).toEqual({
			kind: "question",
			answers: { q1: { options: ["o2"] } },
		});
	});

	it("picks several with number keys and sends them with Enter", async () => {
		await draw({ model: asking, asks: question(true) });
		const link = () => document.querySelector('a[data-id="a"]');
		await key(" ", link());
		await until(() => expect(q("row-ask-option")).not.toBeNull());
		await armed();
		await key("1", link());
		await key("2", link());
		expect(answer).not.toHaveBeenCalled();
		await key("Enter", link());
		expect(answer.mock.calls[0]?.[0].answer).toEqual({
			kind: "question",
			answers: { q1: { options: ["o1", "o2"] } },
		});
	});

	it("leaves Enter to the option it stands on, which it ticks, and sends nothing", async () => {
		const [entry] = [...question(true).values()][0] ?? [];
		const own = {
			...entry,
			ask: { ...entry?.ask, askId: "ask-enter" },
		} as RowAskEntry;
		await draw({ model: asking, asks: new Map([["a", [own]]]) });
		await key(" ", document.querySelector('a[data-id="a"]'));
		await until(() => expect(q("row-ask-option")).not.toBeNull());
		await armed();
		const options = () => [
			...document.querySelectorAll<HTMLElement>(
				'[data-testid="row-ask-option"]',
			),
		];
		const ticked = () => options().map((o) => o.getAttribute("aria-pressed"));
		await key("1", options()[1]);
		expect(ticked()).toEqual(["true", "false"]);
		// A browser clicks the button Enter lands on, unless a listener cancelled the key.
		const e = await enter(options()[1]);
		if (!e.defaultPrevented) await press(options()[1] ?? null);
		expect(ticked()).toEqual(["true", "true"]);
		expect(answer).not.toHaveBeenCalled();
	});

	it("cancels a held Enter on its buttons, and leaves a fresh one alone", async () => {
		await draw({ model: listOf(a), asks: asksFor("a") });
		await key(" ", document.querySelector('a[data-id="a"]'));
		await until(() => expect(q("row-ask-approve")).not.toBeNull());
		await armed();
		const approve = q("row-ask-approve");
		expect((await enter(approve, true)).defaultPrevented).toBe(true);
		expect((await enter(approve)).defaultPrevented).toBe(false);
	});

	it("starts the next question empty when the one being typed for is gone", async () => {
		const other = [...question(false).values()][0]?.[0] as RowAskEntry;
		const later = {
			...other,
			ask: { ...other.ask, askId: "ask-later", title: "Which zone?" },
		};
		const { again } = await draw({
			model: asking,
			asks: new Map([["a", [other, later]]]),
		});
		await key(" ", document.querySelector('a[data-id="a"]'));
		await until(() => expect(q("row-ask-other")).not.toBeNull());
		const field = q<HTMLInputElement>("row-ask-other");
		await act(async () => {
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(field, "Mumbai, then Oregon");
			field?.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(q<HTMLButtonElement>("row-ask-submit")?.disabled).toBe(false);
		await again({ model: asking, asks: new Map([["a", [later]]]) });
		expect(q("row-ask-card")?.textContent).toContain("Which zone?");
		expect(q<HTMLInputElement>("row-ask-other")?.value).toBe("");
		expect(q<HTMLButtonElement>("row-ask-submit")?.disabled).toBe(true);
	});

	it("offers a field for your own answer", async () => {
		await draw({ model: asking, asks: question(false) });
		await key(" ", document.querySelector('a[data-id="a"]'));
		await until(() => expect(q("row-ask-other")).not.toBeNull());
		expect(q<HTMLInputElement>("row-ask-other")?.placeholder).toBe(
			"Or type your own answer",
		);
		expect(q<HTMLButtonElement>("row-ask-submit")?.disabled).toBe(true);
	});

	it("says Ended with nothing to press once its run has ended", async () => {
		await draw({
			model: listOf(a),
			asks: new Map([["a", [{ ...permission("a"), ended: true }]]]),
		});
		await key(" ", document.querySelector('a[data-id="a"]'));
		await until(() => expect(q("row-ask-ended")).not.toBeNull());
		expect(q("row-ask-ended")?.textContent).toBe("Ended");
		expect(q("row-ask-approve")).toBeNull();
	});
});

describe("a phone's ask sheet", () => {
	const a = listOf(row("a", "approval", 2));
	const second = {
		...permission("a"),
		ask: { ...permission("a").ask, askId: "ask-second", title: "Run second" },
	};
	beforeEach(() => {
		const real = window.matchMedia.bind(window);
		vi.spyOn(window, "matchMedia").mockImplementation((query) =>
			query === PHONE
				? ({
						matches: true,
						addEventListener: () => {},
						removeEventListener: () => {},
					} as unknown as MediaQueryList)
				: real(query),
		);
	});
	const open = async () => {
		await press(q("row-why"));
		await until(() => expect(q("row-ask-approve")).not.toBeNull());
	};

	it("takes a tap at once on the ask it opened for, and none for a moment on the ask that replaces it", async () => {
		const { again } = await draw({
			model: a,
			asks: new Map([["a", [permission("a"), second]]]),
		});
		await open();
		await press(q("row-ask-approve"));
		expect(answer.mock.calls.map((c) => c[0].askId)).toEqual(["ask-a"]);
		await again({ model: a, asks: new Map([["a", [second]]]) });
		expect(q("row-ask-card")?.textContent).toContain("Run second");
		await press(q("row-ask-approve"));
		expect(answer).toHaveBeenCalledTimes(1);
		await armed();
		await press(q("row-ask-approve"));
		expect(answer.mock.calls.map((c) => c[0].askId)).toEqual([
			"ask-a",
			"ask-second",
		]);
	});

	it("closes alone on Escape: the drawer around it never hears the key", async () => {
		// Radix's dialogs listen here, on the document as the event comes down.
		const drawer = vi.fn();
		document.addEventListener("keydown", drawer, true);
		try {
			await draw({ model: a, asks: asksFor("a") });
			await open();
			await key("Escape", q("row-ask-approve"));
			expect(q("row-ask-card")).toBeNull();
			expect(drawer).not.toHaveBeenCalled();
			await key("Escape", document.body);
			expect(drawer).toHaveBeenCalledTimes(1);
		} finally {
			document.removeEventListener("keydown", drawer, true);
		}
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
