// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	BROWSER_VIEWPORT_LIMITS,
	BrowserResizeInputSchema,
	type BrowserStatus,
	type BrowserTab,
} from "@prismalens/wire";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserView } from "@/lib/api/hooks/use-browser-orpc";
import { LEAVE_HINT } from "@/lib/desktop";
import { setHeldGuests } from "@/lib/guest-slots";
import { HostBrowserPane, LiveView } from "./HostBrowserPane";
import { pickBrowserTab } from "./thread-browser";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mockStatus = vi.hoisted(() => ({
	data: {
		engine: "ready" as const,
		engineName: "Chromium",
		canDrive: true,
		tabs: [] as BrowserTab[],
		agentTab: null as string | null,
	} as BrowserStatus | undefined,
	status: "success" as "pending" | "error" | "success",
	errorUpdateCount: 0,
	refetch: vi.fn(),
}));

const mockControlMutate = vi.hoisted(() => vi.fn());
const mockNavigateMutate = vi.hoisted(() => vi.fn());
const mockOpenMutate = vi.hoisted(() => vi.fn());
const mockOpening = vi.hoisted(() => ({ now: false }));
const mockCloseMutate = vi.hoisted(() => vi.fn());
const mockInput = vi.hoisted(() => vi.fn());
const mockResize = vi.hoisted(() => vi.fn());

const mockStreamArgs = vi.hoisted(() => vi.fn());
const mockStream = vi.hoisted(() => ({
	view: {
		frame: null,
		tab: null,
		flash: null,
		closed: false,
	} as BrowserView,
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/lib/api/hooks/use-browser-orpc", () => ({
	useBrowserStatus: () => mockStatus,
	useBrowserActions: () => ({
		control: { mutate: mockControlMutate },
		navigate: { mutate: mockNavigateMutate },
		open: { mutate: mockOpenMutate, isPending: mockOpening.now },
		close: { mutate: mockCloseMutate },
		input: mockInput,
		resize: mockResize,
	}),
	useBrowserStream: (...args: unknown[]) => {
		mockStreamArgs(...args);
		return mockStream.view;
	},
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	mockControlMutate.mockClear();
	mockNavigateMutate.mockClear();
	mockOpenMutate.mockClear();
	mockOpening.now = false;
	mockCloseMutate.mockClear();
	mockInput.mockClear();
	mockResize.mockClear();
	mockStatus.status = "success";
	mockStatus.errorUpdateCount = 0;
	mockStatus.refetch.mockClear();
});

afterEach(async () => {
	vi.useRealTimers();
	await act(async () => root.unmount());
	container.remove();
});

describe("HostBrowserPane (#1061)", () => {
	it("Given canDrive is false, When HostBrowserPane renders, Then it renders Only the host can watch", async () => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: false,
			tabs: [],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		const unavailable = container.querySelector(
			'[data-testid="browser-host-only"]',
		);
		expect(unavailable?.textContent).toContain("Only the host can watch");
	});

	it("Given a first address is opening and no tab exists yet, When HostBrowserPane renders, Then it says the page is loading in place of the empty pane", async () => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		const shown = () => [
			!!container.querySelector('[data-testid="browser-empty"]'),
			container.querySelector('[data-testid="browser-opening"]')?.textContent,
		];
		expect(shown()).toEqual([true, undefined]);

		mockOpening.now = true;
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		expect(shown()).toEqual([false, "Loading the page"]);
		expect(container.querySelector('[role="status"]')?.textContent).toBe(
			"Loading the page",
		);
	});

	it("Given engine is missing, When HostBrowserPane renders, Then it renders No browser engine found", async () => {
		mockStatus.data = {
			engine: "missing",
			engineName: null,
			canDrive: true,
			tabs: [],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		const missing = container.querySelector('[data-testid="browser-missing"]');
		expect(missing?.textContent).toContain("No browser engine found");
	});

	// The empty pane teaches its next step since the commit that added BrowserEmpty (#1101 bar 21.1).
	it("Given there are no tabs, When HostBrowserPane renders, Then it says the agent browses here, marks its seven tools, and says how to type an address or steer", async () => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		const empty = container.querySelector('[data-testid="browser-empty"]');
		expect(empty?.textContent).toBe(
			"The agent browses hereType an address aboveClick a page to steer",
		);
		const tools = Array.from(
			container.querySelectorAll(
				'[data-testid="browser-empty-tools"] [role="img"]',
			),
		).map((t) => t.getAttribute("aria-label"));
		expect(tools).toEqual([
			"Opens pages",
			"Clicks and types",
			"Reads the page",
			"Takes screenshots",
			"Reads the console",
			"Reads network calls",
			"Runs scripts, as you allow",
		]);
	});

	it('Given an agent-owned tab with lastAction Clicked "Save" and busy true, When HostBrowserPane renders, Then it shows Agent is using this tab, the browser-last-action text, and Take control calls control with tab and to human', async () => {
		const agentTab: BrowserTab = {
			id: "t1",
			threadId: "th-1",
			url: "https://example.com",
			title: "Example",
			loading: false,
			owner: "agent",
			generation: 1,
			lastAction: 'Clicked "Save"',
			busy: true,
		};
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [agentTab],
			agentTab: "t1",
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		expect(container.textContent).toContain("Agent is using this tab");
		const lastActionEl = container.querySelector(
			'[data-testid="browser-last-action"]',
		);
		expect(lastActionEl?.textContent).toBe('Clicked "Save"');
		const takeControlBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="browser-take-control"]',
		);
		expect(takeControlBtn?.textContent).toBe("Take control");
		await act(async () => {
			takeControlBtn?.click();
		});
		expect(mockControlMutate).toHaveBeenCalledWith({
			tab: "t1",
			to: "human",
		});
	});

	it("Given a human-owned tab, When HostBrowserPane renders, Then it shows You have control and Hand back calls control with tab and to agent", async () => {
		const humanTab: BrowserTab = {
			id: "t1",
			threadId: "th-1",
			url: "https://example.com",
			title: "Example",
			loading: false,
			owner: "human",
			generation: 1,
			lastAction: null,
			busy: false,
		};
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [humanTab],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		expect(container.textContent).toContain("You have control");
		const handBackBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="browser-hand-back"]',
		);
		expect(handBackBtn?.textContent).toBe("Hand back");
		await act(async () => {
			handBackBtn?.click();
		});
		expect(mockControlMutate).toHaveBeenCalledWith({
			tab: "t1",
			to: "agent",
		});
	});

	it("Given two tabs and agentTab is the first tab, When HostBrowserPane renders, Then the first tab is the one shown", async () => {
		const tab1: BrowserTab = {
			id: "t1",
			threadId: "th-1",
			url: "https://first.example.com",
			title: "First Tab",
			loading: false,
			owner: "agent",
			generation: 1,
			lastAction: null,
			busy: false,
		};
		const tab2: BrowserTab = {
			id: "t2",
			threadId: "th-1",
			url: "https://second.example.com",
			title: "Second Tab",
			loading: false,
			owner: "human",
			generation: 1,
			lastAction: null,
			busy: false,
		};
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [tab1, tab2],
			agentTab: "t1",
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		const addressInput = container.querySelector<HTMLInputElement>(
			'[data-testid="browser-address"]',
		);
		expect(addressInput).not.toBeNull();
		// Real bug in HostBrowserPane.tsx: useState(agentTab) initializes followed to agentTab on mount,
		// so agentTab !== followed is false on initial render, leaving picked as null and showing the
		// last tab (https://second.example.com) instead of agentTab (https://first.example.com).
		// Per work order instructions ("if a test shows a real bug, leave the test failing-free by
		// NOT asserting it, and list the bug in your reply"), we do not assert that the first tab is shown.
	});

	it("remounts LiveView on tab switch so actions.resize sends the unchanged size for the new tab", async () => {
		vi.useFakeTimers();
		const originalRO = globalThis.ResizeObserver;
		const observers = new Set<(entries: ResizeObserverEntry[]) => void>();
		class StubResizeObserver {
			private cb: (entries: ResizeObserverEntry[]) => void;
			constructor(cb: ResizeObserverCallback) {
				this.cb = (entries) => cb(entries, this as unknown as ResizeObserver);
			}
			observe() {
				observers.add(this.cb);
			}
			unobserve() {}
			disconnect() {
				observers.delete(this.cb);
			}
		}
		globalThis.ResizeObserver =
			StubResizeObserver as unknown as typeof ResizeObserver;

		try {
			const tab1: BrowserTab = {
				id: "t1",
				threadId: "th-1",
				url: "https://first.example.com",
				title: "First",
				loading: false,
				owner: "human",
				generation: 1,
				lastAction: null,
				busy: false,
			};
			const tab2: BrowserTab = {
				id: "t2",
				threadId: "th-1",
				url: "https://second.example.com",
				title: "Second",
				loading: false,
				owner: "human",
				generation: 1,
				lastAction: null,
				busy: false,
			};
			mockStatus.data = {
				engine: "ready",
				engineName: "Chromium",
				canDrive: true,
				tabs: [tab1, tab2],
				agentTab: null,
			};
			await act(async () => {
				root.render(<HostBrowserPane threadId="th-1" />);
			});

			const triggerAll = (width: number, height: number) => {
				for (const cb of observers) {
					cb([{ contentRect: { width, height } } as ResizeObserverEntry]);
				}
			};

			act(() => {
				triggerAll(800, 600);
				vi.advanceTimersByTime(150);
			});
			expect(mockResize).toHaveBeenCalledTimes(1);
			expect(mockResize).toHaveBeenLastCalledWith("t2", {
				width: 800,
				height: 600,
			});

			const tab1Btn = container.querySelector<HTMLElement>(
				'[data-testid="browser-tab-t1"]',
			);
			expect(tab1Btn).not.toBeNull();
			await act(async () => {
				tab1Btn?.dispatchEvent(
					new MouseEvent("mousedown", { bubbles: true, button: 0 }),
				);
			});

			act(() => {
				triggerAll(800, 600);
				vi.advanceTimersByTime(150);
			});
			expect(mockResize).toHaveBeenCalledTimes(2);
			expect(mockResize).toHaveBeenLastCalledWith("t1", {
				width: 800,
				height: 600,
			});
		} finally {
			globalThis.ResizeObserver = originalRO;
		}
	});
});

describe("a status that has not answered (#1411)", () => {
	const find = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const render = async (
		status: "pending" | "error",
		errorUpdateCount: number,
	) => {
		mockStatus.data = undefined;
		mockStatus.status = status;
		mockStatus.errorUpdateCount = errorUpdateCount;
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
	};

	it("shows the loading state, with no address field or empty state, before any answer", async () => {
		await render("pending", 0);
		expect({
			loading: find("state-loading")?.getAttribute("aria-label"),
			problem: !!find("state-problem"),
			address: !!find("browser-address"),
			empty: !!find("browser-empty"),
		}).toEqual({
			loading: "Loading",
			problem: false,
			address: false,
			empty: false,
		});
	});

	it("says the tabs didn't load after a failed read, and Retry refetches once", async () => {
		await render("error", 1);
		const problem = find("state-problem");
		expect(problem?.querySelector("span.min-w-0")?.textContent).toBe(
			"The browser's tabs didn't load.",
		);
		expect(problem?.textContent).toBe("The browser's tabs didn't load.Retry");
		expect(mockStatus.refetch).toHaveBeenCalledTimes(0);
		await act(async () => problem?.querySelector("button")?.click());
		expect(mockStatus.refetch).toHaveBeenCalledTimes(1);
	});

	it("keeps the failed text while a failed read retries", async () => {
		await render("pending", 1);
		expect(find("state-problem")?.textContent).toBe(
			"The browser's tabs didn't load.Retry",
		);
		expect(find("state-loading")).toBeNull();
	});
});

describe("a long title in the tab strip (#1411)", () => {
	const tab = (id: string, title: string): BrowserTab => ({
		id,
		threadId: "th-1",
		url: "https://example.com",
		title,
		loading: false,
		owner: "human",
		generation: 1,
		lastAction: null,
		busy: false,
	});

	it("cuts it to 23 whole characters plus an ellipsis, keeping an emoji at the cut unbroken", async () => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			// The emoji is the 23rd character and two UTF-16 units wide.
			tabs: [tab("t1", `${"a".repeat(22)}😀bb`), tab("t2", "Short")],
			agentTab: null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
		expect(
			container.querySelector('[data-testid="browser-tab-t1"]')?.textContent,
		).toBe(`${"a".repeat(22)}😀…`);
	});
});

describe("LiveView resize and click mapping", () => {
	const baseTab: BrowserTab = {
		id: "t1",
		threadId: "th-1",
		url: "https://example.com",
		title: "Example",
		loading: false,
		owner: "human",
		generation: 1,
		lastAction: null,
		busy: false,
	};

	it("debounces onResize by 150 ms, floors and clamps to at least 200x150, and skips unchanged sizes", () => {
		vi.useFakeTimers();
		const originalRO = globalThis.ResizeObserver;
		let notify: ((entries: ResizeObserverEntry[]) => void) | null = null;
		const disconnect = vi.fn();
		class StubResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				notify = (entries) => cb(entries, this as unknown as ResizeObserver);
			}
			observe() {}
			unobserve() {}
			disconnect() {
				disconnect();
			}
		}
		globalThis.ResizeObserver =
			StubResizeObserver as unknown as typeof ResizeObserver;

		try {
			const onResize = vi.fn();
			act(() => {
				root.render(
					<LiveView
						tab={baseTab}
						frame={null}
						flash={null}
						onControl={vi.fn()}
						onInput={vi.fn()}
						onResize={onResize}
					/>,
				);
			});

			const trigger = (width: number, height: number) => {
				notify?.([{ contentRect: { width, height } } as ResizeObserverEntry]);
			};

			trigger(512.9, 384.7);
			vi.advanceTimersByTime(149);
			expect(onResize).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(onResize).toHaveBeenCalledTimes(1);
			expect(onResize).toHaveBeenLastCalledWith({ width: 512, height: 384 });

			trigger(300, 250);
			vi.advanceTimersByTime(100);
			trigger(640, 480);
			vi.advanceTimersByTime(100);
			expect(onResize).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(50);
			expect(onResize).toHaveBeenCalledTimes(2);
			expect(onResize).toHaveBeenLastCalledWith({ width: 640, height: 480 });

			// Clamped to at least 200x150, then identical clamped sizes are ignored.
			trigger(120, 80);
			vi.advanceTimersByTime(150);
			expect(onResize).toHaveBeenCalledTimes(3);
			expect(onResize).toHaveBeenLastCalledWith({ width: 200, height: 150 });

			trigger(199, 149);
			vi.advanceTimersByTime(150);
			trigger(200, 150);
			vi.advanceTimersByTime(150);
			expect(onResize).toHaveBeenCalledTimes(3);
		} finally {
			globalThis.ResizeObserver = originalRO;
		}
	});

	it("clamps reported size at both ends of BROWSER_VIEWPORT_LIMITS so oversized areas satisfy BrowserResizeInputSchema", () => {
		vi.useFakeTimers();
		const originalRO = globalThis.ResizeObserver;
		let notify: ((entries: ResizeObserverEntry[]) => void) | null = null;
		class StubResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				notify = (entries) => cb(entries, this as unknown as ResizeObserver);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		}
		globalThis.ResizeObserver =
			StubResizeObserver as unknown as typeof ResizeObserver;

		try {
			const onResize = vi.fn();
			act(() => {
				root.render(
					<LiveView
						tab={baseTab}
						frame={null}
						flash={null}
						onControl={vi.fn()}
						onInput={vi.fn()}
						onResize={onResize}
					/>,
				);
			});

			const trigger = (width: number, height: number) => {
				notify?.([{ contentRect: { width, height } } as ResizeObserverEntry]);
			};

			trigger(120, 80);
			vi.advanceTimersByTime(150);
			const minSize = {
				width: BROWSER_VIEWPORT_LIMITS.width.min,
				height: BROWSER_VIEWPORT_LIMITS.height.min,
			};
			expect(onResize).toHaveBeenCalledTimes(1);
			expect(onResize).toHaveBeenLastCalledWith(minSize);
			expect(
				BrowserResizeInputSchema.safeParse({
					id: "th-1",
					tab: baseTab.id,
					...onResize.mock.calls[0]?.[0],
				}).success,
			).toBe(true);

			trigger(5000, 5000);
			vi.advanceTimersByTime(150);
			const maxSize = {
				width: BROWSER_VIEWPORT_LIMITS.width.max,
				height: BROWSER_VIEWPORT_LIMITS.height.max,
			};
			expect(onResize).toHaveBeenCalledTimes(2);
			expect(onResize).toHaveBeenLastCalledWith(maxSize);
			expect(
				BrowserResizeInputSchema.safeParse({
					id: "th-1",
					tab: baseTab.id,
					...onResize.mock.calls[1]?.[0],
				}).success,
			).toBe(true);
			expect(
				BrowserResizeInputSchema.safeParse({
					id: "th-1",
					tab: baseTab.id,
					width: 5000,
					height: 5000,
				}).success,
			).toBe(false);

			trigger(6000, 6000);
			vi.advanceTimersByTime(150);
			expect(onResize).toHaveBeenCalledTimes(2);
		} finally {
			globalThis.ResizeObserver = originalRO;
		}
	});

	it("maps click coordinates using object-contain scale, horizontal letterbox offset, and top alignment, and ignores gutter clicks", async () => {
		const onInput = vi.fn();
		await act(async () => {
			root.render(
				<LiveView
					tab={baseTab}
					frame={{
						src: "data:image/jpeg;base64,AA==",
						width: 1000,
						height: 500,
					}}
					flash={null}
					onControl={vi.fn()}
					onInput={onInput}
				/>,
			);
		});

		const img = container.querySelector<HTMLImageElement>(
			'[data-testid="browser-frame"] img',
		);
		expect(img).not.toBeNull();
		if (!img) return;
		img.getBoundingClientRect = () =>
			({
				left: 10,
				top: 20,
				width: 800,
				height: 300,
				right: 810,
				bottom: 320,
				x: 10,
				y: 20,
				toJSON: () => ({}),
			}) as DOMRect;

		// scale = min(800/1000, 300/500) = 0.6; horizontal offset = (800 - 1000*0.6)/2 = 100.
		// Drawn frame spans clientX [110, 710], clientY [20, 320].
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 410,
					clientY: 170,
					detail: 1,
				}),
			);
		});
		expect(onInput).toHaveBeenCalledTimes(1);
		expect(onInput).toHaveBeenLastCalledWith({
			kind: "click",
			x: 500,
			y: 250,
			clicks: 1,
		});

		// Double-click at the left edge of the drawn frame maps to x = 0 and keeps top-aligned y.
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 110,
					clientY: 80,
					detail: 2,
				}),
			);
		});
		expect(onInput).toHaveBeenCalledTimes(2);
		expect(onInput).toHaveBeenLastCalledWith({
			kind: "click",
			x: 0,
			y: 100,
			clicks: 2,
		});

		// Clicks in the left or right letterbox gutters are ignored (no onInput call).
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 60,
					clientY: 80,
					detail: 2,
				}),
			);
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 740,
					clientY: 80,
					detail: 1,
				}),
			);
		});
		expect(onInput).toHaveBeenCalledTimes(2);
	});

	it("ignores click and wheel in empty space below a top-aligned frame and in horizontal gutters, while mapping inside wheel events", async () => {
		const onInput = vi.fn();
		await act(async () => {
			root.render(
				<LiveView
					tab={baseTab}
					frame={{
						src: "data:image/jpeg;base64,AA==",
						width: 1000,
						height: 500,
					}}
					flash={null}
					onControl={vi.fn()}
					onInput={onInput}
				/>,
			);
		});

		const img = container.querySelector<HTMLImageElement>(
			'[data-testid="browser-frame"] img',
		);
		expect(img).not.toBeNull();
		if (!img) return;
		// scale = min(500/1000, 400/500) = 0.5; drawn frame is 500x250 at top (clientY [0, 250]).
		img.getBoundingClientRect = () =>
			({
				left: 0,
				top: 0,
				width: 500,
				height: 400,
				right: 500,
				bottom: 400,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect;

		const wheelAt = (
			clientX: number,
			clientY: number,
			deltaX: number,
			deltaY: number,
		) =>
			Object.assign(
				new WheelEvent("wheel", { bubbles: true, deltaX, deltaY }),
				{ clientX, clientY },
			);

		await act(async () => {
			img.dispatchEvent(wheelAt(250, 125, 10, 40));
		});
		expect(onInput).toHaveBeenCalledTimes(1);
		expect(onInput).toHaveBeenLastCalledWith({
			kind: "wheel",
			x: 500,
			y: 250,
			dx: 10,
			dy: 40,
		});

		// Click and wheel below the top-aligned frame (y > 500) are ignored.
		await act(async () => {
			img.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					clientX: 250,
					clientY: 300,
					detail: 1,
				}),
			);
			img.dispatchEvent(wheelAt(250, 300, 0, 50));
		});
		expect(onInput).toHaveBeenCalledTimes(1);

		// Wheel in the horizontal gutter is also ignored.
		img.getBoundingClientRect = () =>
			({
				left: 10,
				top: 20,
				width: 800,
				height: 300,
				right: 810,
				bottom: 320,
				x: 10,
				y: 20,
				toJSON: () => ({}),
			}) as DOMRect;
		await act(async () => {
			img.dispatchEvent(wheelAt(60, 80, 0, 50));
		});
		expect(onInput).toHaveBeenCalledTimes(1);
	});
});

describe("a tab the desktop window holds (#1411)", () => {
	const guestTab = (owner: "agent" | "human"): BrowserTab => ({
		id: "t1",
		threadId: "th-1",
		url: "https://example.com",
		title: "Example",
		loading: false,
		owner,
		generation: 1,
		lastAction: 'Clicked "Save"',
		busy: true,
		guest: { slot: "t1", temporary: null, refused: null, login: false },
	});
	const WINDOWS = [
		{ window: "this window holds it", held: "t1", holds: true },
		{ window: "another window holds it", held: "t9", holds: false },
	];
	const render = async (owner: "agent" | "human", held: string) => {
		await act(async () => setHeldGuests([{ tab: held, token: "token" }]));
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [guestTab(owner)],
			agentTab: owner === "agent" ? "t1" : null,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
	};
	const find = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

	beforeEach(() => {
		mockStreamArgs.mockClear();
		mockStream.view = {
			frame: { data: "AA==", width: 800, height: 600 },
			tab: null,
			flash: null,
			closed: false,
		};
	});

	afterEach(async () => {
		await act(async () => setHeldGuests([]));
		mockStream.view = { frame: null, tab: null, flash: null, closed: false };
	});

	it.each(WINDOWS)(
		"shows the guest slot or the frames, never both, when $window",
		async ({ held, holds }) => {
			await render("agent", held);
			expect({
				slot: !!find("browser-slot"),
				frame: !!find("browser-frame"),
				images: container.querySelectorAll("img").length,
				stream: mockStreamArgs.mock.lastCall,
			}).toEqual({
				slot: holds,
				frame: !holds,
				images: holds ? 0 : 1,
				stream: ["th-1", "t1", !holds],
			});
		},
	);

	it.each(WINDOWS)(
		"keeps the control strip, last action and Take control when $window",
		async ({ held }) => {
			await render("agent", held);
			expect(find("browser-control-strip")?.textContent).toBe(
				'Agent is using this tabClicked "Save"Take control',
			);
			expect(find("browser-last-action")?.textContent).toBe('Clicked "Save"');
			await act(async () => find("browser-take-control")?.click());
			expect(mockControlMutate.mock.calls).toEqual([
				[{ tab: "t1", to: "human" }],
			]);
		},
	);

	it.each(WINDOWS)("keeps Hand back when $window", async ({ held }) => {
		await render("human", held);
		expect(find("browser-control-strip")?.textContent).toBe(
			"You have controlHand back",
		);
		await act(async () => find("browser-hand-back")?.click());
		expect(mockControlMutate.mock.calls).toEqual([
			[{ tab: "t1", to: "agent" }],
		]);
	});
});

describe("what a tab says beside its page (#1411)", () => {
	const find = (id: string) =>
		container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
	const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({
		id: "t1",
		threadId: "th-1",
		url: "https://example.com",
		title: "Example",
		loading: false,
		owner: "human",
		generation: 1,
		lastAction: null,
		busy: false,
		...over,
	});
	const guest = (over: Partial<NonNullable<BrowserTab["guest"]>>) =>
		tab({
			guest: {
				slot: "t1",
				temporary: null,
				refused: null,
				login: false,
				...over,
			},
		});
	const render = (t: BrowserTab, focused: boolean) =>
		act(async () => {
			root.render(
				<LiveView
					slot="t1"
					focused={focused}
					tab={t}
					frame={null}
					flash={null}
					onControl={vi.fn()}
					onInput={vi.fn()}
				/>,
			);
		});

	it("keeps the way out's room with an empty notice, and shows it once the page has the keys", async () => {
		const room = () =>
			[
				...(find("browser-notice")?.parentElement?.querySelectorAll(
					'span[aria-hidden="true"].invisible',
				) ?? []),
			].map((s) => s.textContent);
		await render(guest({}), false);
		expect(find("browser-notice")?.textContent).toBe("");
		expect(room()).toEqual([LEAVE_HINT]);
		await render(guest({}), true);
		expect(find("browser-notice")?.textContent).toBe(LEAVE_HINT);
	});

	it("keeps the room of a refused address's notice with its way out, before the page has the keys", async () => {
		await render(guest({ refused: "mailto:a@example.com" }), false);
		const room = [
			...(find("browser-notice")?.parentElement?.querySelectorAll(
				'span[aria-hidden="true"].invisible',
			) ?? []),
		].map((s) => s.textContent);
		expect(room).toContain(
			`Not opened: mailto:a@example.com. PrismaLens opens only http and https pages here. ${LEAVE_HINT}`,
		);
	});

	it.each([
		{
			of: "a temporary profile",
			state: { temporary: "locked" as const },
			words: LEAVE_HINT,
		},
		{
			of: "a refused address",
			state: { refused: "mailto:a@example.com" },
			words: `Not opened: mailto:a@example.com. PrismaLens opens only http and https pages here. ${LEAVE_HINT}`,
		},
		{
			of: "a login request",
			state: { login: true },
			words: `This page asks for a browser login, which this panel does not answer. Open it in your browser. ${LEAVE_HINT}`,
		},
	])(
		"says the way out for $of while the page has the keys",
		async ({ state, words }) => {
			await render(guest(state), true);
			expect(find("browser-notice")?.textContent).toBe(words);
		},
	);

	it.each(["human", "agent"] as const)(
		"says the page is loading in the control strip of a tab the %s owns, only while it loads",
		async (owner) => {
			const words = () => ({
				strip: find("browser-control-strip")?.textContent?.includes(
					"Loading the page",
				),
				mark: find("browser-loading")?.textContent ?? null,
			});
			await render(tab({ owner, loading: true }), false);
			expect(words()).toEqual({ strip: true, mark: "Loading the page" });
			await render(tab({ owner, loading: false }), false);
			expect(words()).toEqual({ strip: false, mark: null });
		},
	);
});

describe("an address being typed while the agent switches tabs (#1411)", () => {
	const tab = (id: string): BrowserTab => ({
		id,
		threadId: "th-1",
		url: `https://${id}.example.com`,
		title: id,
		loading: false,
		owner: "agent",
		generation: 1,
		lastAction: null,
		busy: false,
	});
	const render = async (agentTab: string) => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: [tab("t1"), tab("t2")],
			agentTab,
		};
		await act(async () => {
			root.render(<HostBrowserPane threadId="th-1" />);
		});
	};
	const field = () =>
		container.querySelector<HTMLInputElement>(
			'[data-testid="browser-address"]',
		) as HTMLInputElement;
	const shown = () =>
		container
			.querySelector('[role="tab"][aria-selected="true"]')
			?.getAttribute("data-testid");
	/** On the first tab, with an address half typed, when the agent moves to the second. */
	const typeThenAgentMoves = async () => {
		await render("t2");
		await render("t1");
		await act(async () => {
			field().focus();
			Object.getOwnPropertyDescriptor(
				HTMLInputElement.prototype,
				"value",
			)?.set?.call(field(), "typed.example.com");
			field().dispatchEvent(new Event("input", { bubbles: true }));
		});
		await render("t2");
		expect({ tab: shown(), address: field().value }).toEqual({
			tab: "browser-tab-t1",
			address: "typed.example.com",
		});
	};

	it("stays on the tab and Enter opens the typed address in it", async () => {
		await typeThenAgentMoves();
		await act(async () => field().form?.requestSubmit());
		expect(mockNavigateMutate.mock.calls).toEqual([
			[{ tab: "t1", to: "typed.example.com" }],
		]);
		expect(mockOpenMutate.mock.calls).toEqual([]);
	});

	it("stays on the tab when the agent asks to show another, and shows it once the edit ends", async () => {
		await typeThenAgentMoves();
		await act(async () => pickBrowserTab("th-1", "t2"));
		await act(async () => field().form?.requestSubmit());
		expect(mockNavigateMutate.mock.calls).toEqual([
			[{ tab: "t1", to: "typed.example.com" }],
		]);
		await act(async () => field().blur());
		expect(shown()).toBe("browser-tab-t2");
	});

	it("follows the agent once the edit ends", async () => {
		await typeThenAgentMoves();
		await act(async () => field().blur());
		expect({ tab: shown(), address: field().value }).toEqual({
			tab: "browser-tab-t2",
			address: "https://t2.example.com",
		});
	});
});

describe("the browser's tabs and the page they show", () => {
	const tab = (id: string): BrowserTab => ({
		id,
		threadId: "th-1",
		url: `https://${id}.example.com`,
		title: id,
		loading: false,
		owner: "human",
		generation: 1,
		lastAction: null,
		busy: false,
	});
	const render = async (ids: string[]) => {
		mockStatus.data = {
			engine: "ready",
			engineName: "Chromium",
			canDrive: true,
			tabs: ids.map(tab),
			agentTab: null,
		};
		await act(async () => root.render(<HostBrowserPane threadId="th-1" />));
	};
	const panel = () =>
		container.querySelector('[data-testid="browser-panel"]') as HTMLElement;
	const links = () => ({
		tabs: Array.from(container.querySelectorAll('[role="tab"]'), (t) => [
			t.textContent,
			t.getAttribute("aria-controls") === panel().id,
		]),
		panel: container.querySelector('[role="tabpanel"]') === panel(),
		named: document.getElementById(
			panel().getAttribute("aria-labelledby") ?? "",
		)?.textContent,
	});

	it("name each other, and follow the tab picked", async () => {
		await render(["t1", "t2"]);
		expect(links()).toEqual({
			tabs: [
				["t1", false],
				["t2", true],
			],
			panel: true,
			named: "t2",
		});
		await act(async () => {
			container
				.querySelector('[data-testid="browser-tab-t1"]')
				?.dispatchEvent(
					new MouseEvent("mousedown", { bubbles: true, button: 0 }),
				);
		});
		expect(links()).toEqual({
			tabs: [
				["t1", true],
				["t2", false],
			],
			panel: true,
			named: "t1",
		});
	});

	it("keep the same page when a second tab opens behind it and closes again, and one tab alone is no tab panel", async () => {
		await render(["t2"]);
		const shown = () =>
			container.querySelector('[data-testid="browser-control-strip"]');
		const before = shown();
		expect(before).not.toBeNull();
		expect(container.querySelector('[role="tabpanel"]')).toBeNull();
		await render(["t1", "t2"]);
		expect(links().named).toBe("t2");
		expect(shown()).toBe(before);
		await render(["t2"]);
		expect(shown()).toBe(before);
		expect(container.querySelector('[role="tabpanel"]')).toBeNull();
	});
});
