// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
globalThis.DOMRect ??= class DOMRect {
	bottom = 0;
	left = 0;
	right = 0;
	top = 0;
	width = 0;
	height = 0;
	x = 0;
	y = 0;
	toJSON() {
		return JSON.stringify(this);
	}
	static fromRect() {
		return new DOMRect();
	}
} as unknown as typeof DOMRect;
if (!Element.prototype.getBoundingClientRect) {
	Element.prototype.getBoundingClientRect = () => new DOMRect();
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

async function pressHeldTrigger(container: HTMLElement, testId: string) {
	const initial = container.querySelector<HTMLButtonElement>(
		`[data-testid="${testId}"]`,
	);
	expect(initial).not.toBeNull();
	expect(document.activeElement).toBe(document.body);

	await act(async () => {
		initial?.dispatchEvent(
			new PointerEvent("pointerdown", {
				bubbles: true,
				cancelable: true,
				button: 0,
				pointerType: "mouse",
			}),
		);
	});
	// Pressing swaps to <Suspense fallback={held}>; focus must land on the mounted held trigger, not body.
	const held = container.querySelector<HTMLButtonElement>(
		`[data-testid="${testId}"]`,
	);
	expect(held).not.toBeNull();
	expect(document.activeElement).toBe(held);
}

const ticks = () => act(async () => new Promise((r) => setTimeout(r, 20)));

describe("held kit trigger focus on pointer press before Radix loads", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		vi.resetModules();
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		})) as unknown as typeof window.matchMedia;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
		document.body.innerHTML = "";
		vi.restoreAllMocks();
	});

	it("Menu: pointer press before MenuImpl loads keeps focus on the held trigger instead of body, then focuses the opened menu once MenuImpl arrives", async () => {
		const gate = deferred();
		vi.doMock("./MenuImpl", async () => {
			await gate.promise;
			return vi.importActual<typeof import("./MenuImpl")>("./MenuImpl");
		});
		const fp = await import("@/lib/first-paint");
		fp.holdForFirstPaint("/new");
		const { Menu } = await import("./Menu");

		await act(async () => {
			root.render(
				<Menu
					trigger={
						<button type="button" data-testid="menu-trigger">
							More
						</button>
					}
					entries={[{ id: "copy", label: "Copy", onSelect: () => {} }]}
					label="Actions"
				/>,
			);
		});

		await pressHeldTrigger(container, "menu-trigger");

		await act(async () => {
			gate.resolve();
		});
		await ticks();

		const menu = document.querySelector<HTMLElement>('[role="menu"]');
		expect(menu).not.toBeNull();
		expect(document.activeElement).not.toBe(document.body);
		expect(document.activeElement).toBe(menu);
	});

	it("KitPopover: pointer press before PopoverImpl loads keeps focus on the held trigger instead of body, then focuses the opened popover once PopoverImpl arrives", async () => {
		const gate = deferred();
		vi.doMock("./PopoverImpl", async () => {
			await gate.promise;
			return vi.importActual<typeof import("./PopoverImpl")>("./PopoverImpl");
		});
		const fp = await import("@/lib/first-paint");
		fp.holdForFirstPaint("/new");
		const { KitPopover } = await import("./Popover");

		await act(async () => {
			root.render(
				<KitPopover
					trigger={
						<button type="button" data-testid="popover-trigger">
							Open
						</button>
					}
					family="picker"
					label="Subject"
				>
					<div data-testid="popover-body">Items</div>
				</KitPopover>,
			);
		});

		await pressHeldTrigger(container, "popover-trigger");

		await act(async () => {
			gate.resolve();
		});
		await ticks();

		const pop = document.querySelector<HTMLElement>('[data-float="pop"]');
		expect(pop).not.toBeNull();
		expect(document.activeElement).not.toBe(document.body);
		expect(document.activeElement).toBe(pop);
	});

	it("Picker: pointer press before PopoverImpl loads keeps focus on the held trigger instead of body, then hands focus to the Radix trigger before PickerList loads and to the list once it arrives", async () => {
		const popGate = deferred();
		const listGate = deferred();
		vi.doMock("./PopoverImpl", async () => {
			await popGate.promise;
			return vi.importActual<typeof import("./PopoverImpl")>("./PopoverImpl");
		});
		vi.doMock("./PickerList", async () => {
			await listGate.promise;
			return vi.importActual<typeof import("./PickerList")>("./PickerList");
		});
		const fp = await import("@/lib/first-paint");
		fp.holdForFirstPaint("/new");
		const { Picker } = await import("./Picker");

		await act(async () => {
			root.render(
				<Picker
					label="Model"
					options={[{ id: "m1", name: "Model 1" }]}
					value="m1"
					onChange={vi.fn()}
					testId="picker-trigger"
				/>,
			);
		});

		await pressHeldTrigger(container, "picker-trigger");

		await act(async () => {
			popGate.resolve();
		});
		await ticks();

		const pop = document.querySelector<HTMLElement>('[data-float="pop"]');
		const radixTrigger = container.querySelector<HTMLButtonElement>(
			'[data-testid="picker-trigger"]',
		);
		expect(pop).not.toBeNull();
		expect(document.activeElement).not.toBe(document.body);
		expect(document.activeElement).toBe(radixTrigger);

		await act(async () => {
			listGate.resolve();
		});
		await ticks();

		const list = document.querySelector<HTMLElement>("[cmdk-list]");
		expect(list).not.toBeNull();
		expect(document.activeElement).toBe(list);
	});
});
