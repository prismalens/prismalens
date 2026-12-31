// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hint } from "@/components/shared/Hint";
import { KitPopover } from "./Popover";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	document.body.innerHTML = "";
});

/** Radix moves focus on a zero-delay timer after a layer opens or closes. */
const settle = () =>
	act(async () => {
		await new Promise((r) => setTimeout(r, 0));
	});

const find = (selector: string) => {
	const el = document.querySelector<HTMLElement>(selector);
	if (!el) throw new Error(`not rendered: ${selector}`);
	return el;
};

const popup = () => document.querySelector('[data-float="pop"]');
const hint = () => document.querySelector('[data-testid="hint"]');

async function pressEscape() {
	await act(async () => {
		document.activeElement?.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Escape",
				bubbles: true,
				cancelable: true,
			}),
		);
	});
	await settle();
}

describe("Escape with a tooltip inside a KitPopover (#1335)", () => {
	it("closes only the tooltip on the first Escape, and the popover on the second", async () => {
		await act(async () =>
			root.render(
				<KitPopover
					family="card"
					label="Details"
					trigger={
						<button type="button" data-testid="trigger">
							Open
						</button>
					}
				>
					<input data-testid="field" />
					<Hint label="Copy branch">
						<button type="button" data-testid="control">
							Copy
						</button>
					</Hint>
				</KitPopover>,
			),
		);
		await act(async () => find('[data-testid="trigger"]').click());
		await settle();
		await act(async () => find('[data-testid="field"]').focus());
		expect(hint()).toBeNull();
		await act(async () => find('[data-testid="control"]').focus());
		await settle();
		expect(hint()?.textContent).toBe("Copy branch");
		expect(popup()?.getAttribute("aria-label")).toBe("Details");

		await pressEscape();

		expect(hint()).toBeNull();
		expect(popup()?.getAttribute("aria-label")).toBe("Details");
		expect(document.activeElement).toBe(find('[data-testid="control"]'));

		await pressEscape();

		expect(popup()).toBeNull();
		expect(document.activeElement).toBe(find('[data-testid="trigger"]'));
	});
});
