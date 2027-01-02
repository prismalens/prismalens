// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { userEvent as simulated } from "storybook/test";

/** What a story's `play` presses and clicks with. */
export interface Input {
	/** Keys in user-event's syntax: `{Enter}`, `{Shift>}{Tab}{/Shift}`, `abc`. */
	press: (keys: string) => Promise<void>;
	/** A click on the element's middle, or at `at` from its top left corner. */
	click: (el: Element, at?: { x: number; y: number }) => Promise<void>;
	/** A click on an element that says it is disabled, which the driver otherwise waits out. */
	clickDisabled: (el: Element) => Promise<void>;
	rightClick: (el: Element) => Promise<void>;
	hover: (el: Element) => Promise<void>;
	/** Turns the wheel down by `y` pixels with the pointer over the element's middle. */
	wheel: (el: Element, y: number) => Promise<void>;
}

/**
 * Under `pnpm test:stories` the keys and clicks are the browser's own, sent by Playwright, so Tab
 * order, inertness and the top layer are what a person meets. In Storybook's window, where no
 * driver is attached, they are simulated: watch a play there, trust it only from the test run.
 */
export async function input(): Promise<Input> {
	// Under the test run the driver is required: a failed import fails the story, never simulates.
	const real = (globalThis as { __vitest_browser__?: boolean })
		.__vitest_browser__
		? await import("vitest/browser")
		: null;
	if (real) {
		const user = real.userEvent.setup();
		return {
			press: (keys) => user.keyboard(keys),
			click: (el, at) => user.click(el, at ? { position: at } : undefined),
			clickDisabled: (el) => user.click(el, { force: true }),
			rightClick: (el) => user.click(el, { button: "right" }),
			hover: (el) => user.hover(el),
			wheel: (el, y) => user.wheel(el, { delta: { y } }),
		};
	}
	const user = simulated.setup();
	return {
		press: async (keys) => {
			await user.keyboard(keys);
		},
		click: async (el, at) => {
			const box = el.getBoundingClientRect();
			await user.pointer({
				keys: "[MouseLeft]",
				target: el,
				coords: at
					? { clientX: box.left + at.x, clientY: box.top + at.y }
					: undefined,
			});
		},
		clickDisabled: async (el) => {
			await user.pointer({ keys: "[MouseLeft]", target: el });
		},
		rightClick: async (el) => {
			await user.pointer({ keys: "[MouseRight]", target: el });
		},
		hover: (el) => user.hover(el),
		wheel: async (el, y) => {
			el.dispatchEvent(new WheelEvent("wheel", { deltaY: y, bubbles: true }));
		},
	};
}

/** The element with focus, for `expect(focused()).toBe(el)`. */
export const focused = () => document.activeElement;

/**
 * The keydown an input method sends for a key it is composing with, or the same event
 * uncomposed: no driver types through an input method.
 */
export const keydown = (el: Element, key: string, isComposing: boolean) =>
	el.dispatchEvent(
		new KeyboardEvent("keydown", {
			key,
			isComposing,
			bubbles: true,
			cancelable: true,
		}),
	);

/**
 * Whether the element is drawn at its own middle: false where a scroller cuts it off or
 * another layer covers it.
 */
export function inView(el: Element) {
	const at = el.getBoundingClientRect();
	return el.contains(
		document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2),
	);
}
