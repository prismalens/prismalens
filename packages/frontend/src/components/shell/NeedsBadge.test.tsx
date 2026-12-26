// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { PendingAsk, ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RowAskEntry } from "@/components/shell/RowAsk";
import type { ThreadListModel } from "@/lib/thread-list";
import { threadList } from "@/lib/thread-list";
import { waitForUi } from "@/test/wait-for-ui";
import { NeedsBadge, NeedsBadgePart } from "./NeedsBadge";
import { NeedsList } from "./NeedsList";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const answer = vi.fn();
let pathname = "/";
vi.mock("@tanstack/react-router", () => ({
	useLocation: () => pathname,
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: ReactNode }) =>
		createElement("a", props, children),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: answer, isPending: false }),
	useAnsweredHere: () => [],
	// The Interrupted card's Resume (`needs.resume`).
	useResumeInvestigation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-session-orpc", () => ({
	useRetryNow: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/api/hooks/use-settings-orpc", () => ({
	useHarnesses: () => ({ data: undefined }),
}));
let listed: ThreadListModel;
vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/components/shell/ThreadList", () => ({
	RowProviders: ({ children }: { children?: ReactNode }) => children,
	useThreadListModel: () => ({ model: listed, asks: new Map() }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const thread = (id: string, status: string): ThreadRow =>
	({
		id,
		title: `Thread ${id}`,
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
		state: { status },
	}) as unknown as ThreadRow;

const unit = (t: ThreadRow): ThreadUnit => ({
	section: "active",
	threads: [t],
});

const permission = (threadId: string): RowAskEntry => ({
	ask: {
		askId: `ask-${threadId}`,
		threadId,
		kind: "permission",
		title: "Run kubectl rollout restart",
		openedAt: "2026-11-12T11:00:00.000Z",
		source: { kind: "agent" },
	} as unknown as PendingAsk,
	ended: false,
	accessLevel: null,
});

let container: HTMLDivElement;
let root: Root;
/** A failed thread's Retry sends a message, so its row reads the query client. */
const inApp = (el: ReactNode) =>
	createElement(QueryClientProvider, { client: new QueryClient() }, el);

beforeEach(() => {
	answer.mockReset();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	vi.useRealTimers();
});

const list = (
	needs: ThreadListModel["needs"],
	asks = new Map<string, RowAskEntry[]>(),
) =>
	act(async () =>
		root.render(inApp(createElement(NeedsList, { needs, asks, now: NOW }))),
	);
const kinds = () =>
	Array.from(document.querySelectorAll('[data-testid="needs-kind"]')).map(
		(t) => ({
			label: t.getAttribute("aria-label"),
			rows: Array.from(
				t.querySelectorAll('[data-testid="thread-row-wrap"]'),
			).map((r) => r.getAttribute("data-row")),
		}),
	);

describe("the Needs you list groups threads by what they need", () => {
	it("puts questions first, then approvals, then what only wants a look, each with its count", async () => {
		const model = threadList([
			unit(thread("i", "interrupted")),
			unit(thread("q", "question")),
			unit(thread("b", "blocked")),
			unit(thread("a", "approval")),
		]);
		await list(model.needs);
		expect(kinds()).toEqual([
			{ label: "Questions: 1", rows: ["q"] },
			{ label: "Approvals: 1", rows: ["a"] },
			{ label: "To look at: 2", rows: ["i", "b"] },
		]);
	});

	it("says so when nothing needs you", async () => {
		await list([]);
		expect(container.textContent).toBe("Nothing needs you");
	});

	it("draws the sidebar's own row: its mark, title and project line", async () => {
		const model = threadList([unit(thread("p", "approval"))]);
		await list(model.needs, new Map([["p", [permission("p")]]]));
		const row = container.querySelector(
			'[data-testid="thread-row-wrap"]',
		) as HTMLElement;
		expect(
			row.querySelector("[data-fact=status]")?.getAttribute("aria-label"),
		).toMatch(/^Approval needed/);
		expect(row.querySelector("[data-fact=title]")?.textContent).toBe(
			"Thread p",
		);
		expect(row.querySelector('[data-testid="row-place"]')?.textContent).toBe(
			"No project",
		);
	});

	it("answers a waiting permission with Approve from the row's own card", async () => {
		const model = threadList([unit(thread("p", "approval"))]);
		await list(model.needs, new Map([["p", [permission("p")]]]));
		const row = container.querySelector(
			'[data-testid="thread-row"]',
		) as HTMLElement;
		await act(async () => {
			row.dispatchEvent(
				new KeyboardEvent("keydown", { key: " ", bubbles: true }),
			);
		});
		const approve = () =>
			document.querySelector<HTMLButtonElement>(
				'[data-testid="row-ask-card"] [data-testid="row-ask-approve"]',
			);
		await waitForUi(() => expect(approve()).not.toBeNull());
		// A press that lands as the card appears is dropped (RowAskPop's ARM_MS).
		await act(async () => {
			await new Promise((r) => setTimeout(r, 450));
		});
		await act(async () => approve()?.click());
		expect(answer.mock.calls[0]?.[0]).toEqual({
			id: "p",
			askId: "ask-p",
			answer: { kind: "permission", decision: "approve", scope: "once" },
		});
	});

	it("answers by the keys the open card names, Y and N, and by none while it is closed or has just opened", async () => {
		const model = threadList([unit(thread("p", "approval"))]);
		await list(model.needs, new Map([["p", [permission("p")]]]));
		const press = (key: string) =>
			act(async () => {
				document.body.dispatchEvent(
					new KeyboardEvent("keydown", { key, bubbles: true }),
				);
			});
		await press("y");
		expect(answer.mock.calls).toEqual([]);
		const row = container.querySelector(
			'[data-testid="thread-row"]',
		) as HTMLElement;
		await act(async () => {
			row.dispatchEvent(
				new KeyboardEvent("keydown", { key: " ", bubbles: true }),
			);
		});
		await waitForUi(() =>
			expect(
				document.querySelector('[data-testid="row-ask-card"]'),
			).not.toBeNull(),
		);
		await press("y");
		expect(answer.mock.calls).toEqual([]);
		// The card takes keys once it has stood for 400 ms.
		await act(async () => {
			await new Promise((r) => setTimeout(r, 450));
		});
		await press("y");
		await press("n");
		expect(answer.mock.calls.map(([sent]) => sent)).toEqual([
			{
				id: "p",
				askId: "ask-p",
				answer: { kind: "permission", decision: "approve", scope: "once" },
			},
			{
				id: "p",
				askId: "ask-p",
				answer: { kind: "permission", decision: "deny" },
			},
		]);
	});
});

describe("the Needs you badge (#1247 D25)", () => {
	const badge = () =>
		container.querySelector('[data-testid="badge"]') as HTMLButtonElement;
	const draw = () =>
		act(async () =>
			root.render(inApp(createElement(NeedsBadge, { testId: "badge" }))),
		);

	it("counts only the threads that wait for an answer, marks the rest without a number, and is gone when nothing needs you", async () => {
		listed = threadList(
			[unit(thread("i", "interrupted")), unit(thread("q", "question"))],
			9,
		);
		await draw();
		expect(badge().textContent).toBe("1");
		expect(badge().getAttribute("aria-label")).toBe(
			"1 to answer, 8 need a look",
		);
		expect(badge().dataset.asks).toBe("true");
		listed = threadList([unit(thread("i", "interrupted"))], 12);
		await draw();
		expect(badge().textContent).toBe("");
		expect(badge().getAttribute("aria-label")).toBe("12 need a look");
		expect(badge().dataset.asks).toBeUndefined();
		listed = threadList([]);
		await draw();
		expect(badge()).toBeNull();
	});

	it("previews the grouped list on hover, closes when the pointer leaves, and stays open after a click", async () => {
		vi.useFakeTimers();
		listed = threadList([
			unit(thread("q", "question")),
			unit(thread("i", "interrupted")),
		]);
		// The popover's code loads after the first paint; here it is in before the badge draws.
		await NeedsBadgePart.preload(true);
		await draw();
		const popover = () =>
			document.querySelector(
				'[data-testid="needs-popover"][data-state="open"]',
			);
		await act(async () => {
			badge().dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			vi.advanceTimersByTime(150);
		});
		expect(
			popover()?.querySelectorAll('[data-testid="thread-row-wrap"]').length,
		).toBe(2);
		await act(async () => {
			badge().dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					pointerType: "mouse",
					relatedTarget: document.body,
				}),
			);
			vi.advanceTimersByTime(150);
		});
		expect(popover()).toBeNull();
		await act(async () => badge().click());
		await act(async () => {
			badge().dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					pointerType: "mouse",
					relatedTarget: document.body,
				}),
			);
			vi.advanceTimersByTime(150);
		});
		expect(
			popover()?.querySelectorAll('[data-testid="needs-kind"]').length,
		).toBe(2);
	});
	it("stays closed after Escape though focus returns to the badge", async () => {
		vi.useFakeTimers();
		listed = threadList([unit(thread("q", "question"))]);
		await NeedsBadgePart.preload(true);
		await draw();
		const popover = () =>
			document.querySelector(
				'[data-testid="needs-popover"][data-state="open"]',
			);
		// A keyboard press, so focus that lands on the badge matches :focus-visible.
		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
			badge().focus();
			vi.advanceTimersByTime(150);
		});
		expect(popover()).not.toBeNull();
		await act(async () => badge().click());
		// The reader tabs into the list, then presses Escape there.
		const link = popover()?.querySelector("a") as HTMLAnchorElement;
		await act(async () => link.focus());
		expect(document.activeElement).toBe(link);
		await act(async () => {
			link.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
			vi.advanceTimersByTime(150);
		});
		// Radix gives focus back to the badge on the next tick.
		await act(async () => vi.advanceTimersByTime(1));
		expect(document.activeElement).toBe(badge());
		await act(async () => vi.advanceTimersByTime(300));
		expect(popover()).toBeNull();
	});
	it("closes when a thread opens from it, and takes no focus back from that thread", async () => {
		listed = threadList([unit(thread("q", "question"))]);
		await NeedsBadgePart.preload(true);
		await draw();
		await act(async () => badge().click());
		const popover = () =>
			document.querySelector(
				'[data-testid="needs-popover"][data-state="open"]',
			);
		expect(popover()).not.toBeNull();
		// The opened thread's message box, which takes the focus as its page draws.
		const box = document.createElement("textarea");
		document.body.append(box);
		pathname = "/threads/q";
		await act(async () => {
			box.focus();
			root.render(inApp(createElement(NeedsBadge, { testId: "badge" })));
		});
		await act(async () => new Promise((r) => setTimeout(r, 20)));
		expect(popover()).toBeNull();
		expect(document.activeElement).toBe(box);
		box.remove();
		pathname = "/";
	});
	it("opens the list for a click that came before the badge's code had loaded", async () => {
		vi.resetModules();
		const fresh = await import("./NeedsBadge");
		listed = threadList([unit(thread("q", "question"))]);
		await act(async () =>
			root.render(
				// React runs a new part's effects twice here, as the dev app does.
				createElement(
					StrictMode,
					null,
					inApp(createElement(fresh.NeedsBadge, { testId: "badge" })),
				),
			),
		);
		await act(async () => badge().click());
		await act(async () => {
			await fresh.NeedsBadgePart.preload(true);
		});
		await waitForUi(() =>
			expect(
				document.querySelector(
					'[data-testid="needs-popover"][data-state="open"]',
				),
			).not.toBeNull(),
		);
	});
});
