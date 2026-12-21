// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ThreadRow, ThreadUnit } from "@prismalens/contracts";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { DefaultAgent } from "@/components/kit/MarkBadges";
import { threadList } from "@/lib/thread-list";
import { ThreadTreeView } from "./ThreadTree";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => vi.fn(),
	Link: ({ children, ...props }: { children?: ReactNode }) =>
		createElement("a", props, children),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/shell/ThreadMenu", () => ({
	ThreadContextMenu: ({ children }: { children?: ReactNode }) => children,
	ThreadMenu: () => null,
}));
vi.mock("@/lib/api/hooks/use-investigations-orpc", () => ({
	useAnswerAsk: () => ({ mutate: vi.fn(), isPending: false }),
	useAnsweredHere: () => [],
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ via: "token", managesPairing: true }),
}));

const NOW = Date.parse("2026-11-12T12:00:00.000Z");

const thread = (over: Partial<ThreadRow> & { state?: unknown }): ThreadRow =>
	({
		id: "t",
		title: "Thread",
		status: "completed",
		kind: "chat",
		origin: "local",
		schemaVersion: 1,
		createdAt: "2026-11-12T10:00:00.000Z",
		updatedAt: "2026-11-12T10:00:00.000Z",
		lastActivityAt: "2026-11-12T11:00:00.000Z",
		lastVisitedAt: "2026-11-12T11:30:00.000Z",
		settledAt: null,
		unseen: false,
		latestText: null,
		projectName: null,
		titleSetBy: null,
		serviceName: null,
		section: "active",
		...over,
	}) as ThreadRow;

const one = (t: ThreadRow): ThreadUnit => ({
	section: "active",
	incident: null,
	threads: [t],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	vi.useRealTimers();
	await act(async () => root.unmount());
	container.remove();
});

const render = (threads: ThreadRow[]) =>
	act(async () =>
		root.render(
			createElement(
				DefaultAgent.Provider,
				{ value: { id: "claude-code" } },
				createElement(ThreadTreeView, {
					model: threadList(threads.map(one)),
					asks: new Map(),
					now: NOW,
					currentId: null,
				}),
			),
		),
	);

const wrapOf = (id: string) => {
	const wrap = container
		.querySelector(`[data-testid="thread-row"][data-id="${id}"]`)
		?.closest('[data-testid="thread-row-wrap"]');
	if (!wrap) throw new Error(`no row ${id}`);
	return wrap;
};

// A real pointer always comes from somewhere: `from` is the element it left.
const hover = (
	el: Element | null | undefined,
	type: "pointerover" | "pointerout",
	from: Element | null = null,
) =>
	act(async () => {
		el?.dispatchEvent(
			new PointerEvent(type, {
				bubbles: true,
				pointerType: "mouse",
				relatedTarget: from,
			}),
		);
	});
const card = (id: string) =>
	document.body.querySelector(`[data-testid="${id}"]`);

// Rest timing runs on fake timers; only the timeout pair is faked, so React's scheduler is untouched.
const fakeTime = () =>
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const tick = (ms: number) =>
	act(async () => {
		vi.advanceTimersByTime(ms);
	});

describe("resting on a row (#1020)", () => {
	const pr = {
		number: 412,
		tone: "open",
		count: 2,
		stack: [
			{ number: 412, tone: "open", title: "fix: retry the payment" },
			{ number: 410, tone: "merged", title: "test: cover rounding" },
		],
	};

	// Both cards' bodies are lazy modules: load them once on real timers so fake-timed tests draw them at once.
	beforeAll(async () => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		await render([
			thread({
				id: "w",
				projectName: "checkout-api",
				pr,
			} as Partial<ThreadRow>),
		]);
		await hover(wrapOf("w"), "pointerover");
		await vi.waitFor(
			() =>
				expect(
					card("row-rest-card")?.querySelector('[data-testid="row-place"]') ??
						null,
				).not.toBeNull(),
			{ timeout: 3000 },
		);
		const row = wrapOf("w");
		await hover(
			row.querySelector('[data-testid="thread-row"]'),
			"pointerout",
			row.querySelector('[data-testid="row-badge-pr"]'),
		);
		await vi.waitFor(
			() =>
				expect(card("row-pr-list")?.querySelector("li") ?? null).not.toBeNull(),
			{ timeout: 3000 },
		);
		await act(async () => root.unmount());
		container.remove();
	});

	it("opens one card beside the row with its place and counts, swaps it for the PR list on the PR badge, and closes both on leaving", async () => {
		await render([
			thread({
				id: "r",
				projectName: "checkout-api",
				commits: 3,
				pr,
				harness: "codex",
			} as Partial<ThreadRow>),
		]);
		const wrap = wrapOf("r");
		await hover(wrap, "pointerover");
		// The card's box draws before its lazy body, so the wait is on the body.
		await vi.waitFor(
			() =>
				expect(
					card("row-rest-card")?.querySelector('[data-testid="peek-counts"]')
						?.textContent,
				).toBe("3 commits"),
			{ timeout: 3000 },
		);
		expect(
			card("row-rest-card")
				?.querySelector('[data-testid="row-place"]')
				?.getAttribute("aria-label"),
		).toBe("Project checkout-api");
		// The row's lazy menu wrapper redraws it once on load, so it is found again.
		const row = wrapOf("r");
		// React reads a move between its own nodes from the out event of the node left.
		await hover(
			row.querySelector('[data-testid="thread-row"]'),
			"pointerout",
			row.querySelector('[data-testid="row-badge-pr"]'),
		);
		await vi.waitFor(() => expect(card("row-pr-list")).not.toBeNull(), {
			timeout: 3000,
		});
		expect(card("row-rest-card")).toBeNull();
		expect(
			[...(card("row-pr-list")?.querySelectorAll("li") ?? [])].map(
				(li) => li.textContent,
			),
		).toEqual(["#412fix: retry the payment", "#410test: cover rounding"]);
		// Leaving the badge for the row closes the PR list and starts a row rest.
		fakeTime();
		await hover(
			row.querySelector('[data-testid="row-badge-pr"]'),
			"pointerout",
			row.querySelector('[data-testid="thread-row"]'),
		);
		expect(card("row-pr-list")).toBeNull();
		await hover(row, "pointerout");
		expect(card("row-pr-list")).toBeNull();
		expect(card("row-rest-card")).toBeNull();
		// Leaving the row cancelled that rest: nothing opens past its 450 ms.
		await tick(1000);
		expect(card("row-pr-list")).toBeNull();
		expect(card("row-rest-card")).toBeNull();
	});

	it("opens no card while the list scrolls under a resting pointer, closes an open one, and ignores other scrolls", async () => {
		await render([thread({ id: "s" })]);
		const other = document.createElement("div");
		document.body.appendChild(other);
		fakeTime();
		await hover(wrapOf("s"), "pointerover");
		await act(async () => {
			container.dispatchEvent(new Event("scroll"));
		});
		await tick(1000);
		expect(card("row-rest-card")).toBeNull();
		await hover(wrapOf("s"), "pointerover");
		await tick(450);
		expect(card("row-rest-card")).not.toBeNull();
		await act(async () => {
			other.dispatchEvent(new Event("scroll"));
		});
		expect(card("row-rest-card")).not.toBeNull();
		await act(async () => {
			container.dispatchEvent(new Event("scroll"));
		});
		expect(card("row-rest-card")).toBeNull();
		other.remove();
	});

	const listScroll = () =>
		act(async () => {
			container.dispatchEvent(new Event("scroll"));
		});
	const move = (el: Element | null | undefined) =>
		act(async () => {
			el?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
		});

	it("after a list scroll cancels a pending rest, opens nothing while the pointer is still, then opens the card on the next move over the same row", async () => {
		await render([thread({ id: "m" })]);
		fakeTime();
		await hover(wrapOf("m"), "pointerover");
		await listScroll();
		await tick(1000);
		expect(card("row-rest-card")).toBeNull();
		await move(wrapOf("m").querySelector('[data-testid="thread-row"]'));
		// A full 450 ms rest from the move, not a shorter one.
		await tick(449);
		expect(card("row-rest-card")).toBeNull();
		await tick(1);
		expect(card("row-rest-card")).not.toBeNull();
	});

	it("after a list scroll closes an open card, keeps it shut while the pointer is still, and starts a new rest on the next move over the same row", async () => {
		await render([thread({ id: "o" })]);
		await hover(wrapOf("o"), "pointerover");
		await vi.waitFor(() => expect(card("row-rest-card")).not.toBeNull(), {
			timeout: 3000,
		});
		fakeTime();
		await listScroll();
		expect(card("row-rest-card")).toBeNull();
		await tick(1000);
		expect(card("row-rest-card")).toBeNull();
		await move(wrapOf("o").querySelector('[data-testid="thread-row"]'));
		// A new full 450 ms rest, not an instant or shorter reopen.
		await tick(449);
		expect(card("row-rest-card")).toBeNull();
		await tick(1);
		expect(card("row-rest-card")).not.toBeNull();
	});

	it("after a list scroll closes the PR list, opens it again on the next move over the PR badge after a full rest", async () => {
		await render([thread({ id: "p", pr } as Partial<ThreadRow>)]);
		await hover(wrapOf("p"), "pointerover");
		await vi.waitFor(() => expect(card("row-rest-card")).not.toBeNull(), {
			timeout: 3000,
		});
		const row = wrapOf("p");
		const badge = row.querySelector('[data-testid="row-badge-pr"]');
		await hover(
			row.querySelector('[data-testid="thread-row"]'),
			"pointerout",
			badge,
		);
		await vi.waitFor(() => expect(card("row-pr-list")).not.toBeNull(), {
			timeout: 3000,
		});
		fakeTime();
		await listScroll();
		expect(card("row-pr-list")).toBeNull();
		await tick(1000);
		expect(card("row-pr-list")).toBeNull();
		expect(card("row-rest-card")).toBeNull();
		await move(wrapOf("p").querySelector('[data-testid="row-badge-pr"]'));
		// A full 150 ms PR rest from the move, not a shorter one.
		await tick(149);
		expect(card("row-pr-list")).toBeNull();
		await tick(1);
		expect(card("row-pr-list")).not.toBeNull();
		expect(card("row-rest-card")).toBeNull();
	});

	it("after a list scroll, opens nothing once the pointer has left the row", async () => {
		await render([thread({ id: "l" })]);
		const outside = document.createElement("div");
		document.body.appendChild(outside);
		fakeTime();
		await hover(wrapOf("l"), "pointerover");
		await listScroll();
		await hover(wrapOf("l"), "pointerout", outside);
		await move(outside);
		await tick(1000);
		expect(card("row-rest-card")).toBeNull();
		outside.remove();
	});

	it("closes the rest card when Space opens the row's own card, and Escape leaves no card", async () => {
		await render([thread({ id: "k" })]);
		await hover(wrapOf("k"), "pointerover");
		await vi.waitFor(() => expect(card("row-rest-card")).not.toBeNull(), {
			timeout: 3000,
		});
		const key = (k: string) =>
			act(async () => {
				wrapOf("k")
					.querySelector('[data-testid="thread-row"]')
					?.dispatchEvent(
						new KeyboardEvent("keydown", { key: k, bubbles: true }),
					);
			});
		await key(" ");
		await vi.waitFor(() => expect(card("row-peek")).not.toBeNull(), {
			timeout: 3000,
		});
		expect(card("row-rest-card")).toBeNull();
		await key("Escape");
		expect(card("row-peek")).toBeNull();
		expect(card("row-rest-card")).toBeNull();
	});

	it("opens nothing for a touch, which has no rest", async () => {
		await render([thread({ id: "t" })]);
		fakeTime();
		await act(async () => {
			wrapOf("t").dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					pointerType: "touch",
				}),
			);
		});
		await tick(1000);
		expect(card("row-rest-card")).toBeNull();
	});
});
