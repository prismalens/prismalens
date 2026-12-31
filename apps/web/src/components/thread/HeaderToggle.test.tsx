// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderToggle } from "./HeaderToggle";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("HeaderToggle", () => {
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

	it("renders button with accessibility attributes and responds to click", async () => {
		const onToggle = vi.fn();
		await act(async () => {
			root.render(
				<HeaderToggle
					label="Open the panel"
					pressed={false}
					disabled={false}
					onToggle={onToggle}
					icon={<span data-testid="toggle-icon">Icon</span>}
					testId="panel-toggle"
					controls="thread-panel"
				/>,
			);
		});

		const btn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(btn).not.toBeNull();
		expect(btn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(btn?.getAttribute("aria-expanded")).toBe("false");
		expect(btn?.getAttribute("aria-controls")).toBe("thread-panel");
		expect(btn?.disabled).toBe(false);

		await act(async () => {
			btn?.click();
		});

		expect(onToggle).toHaveBeenCalledTimes(1);
	});

	it("reflects pressed state and aria-disabled state without native disabled attribute", async () => {
		const onToggle = vi.fn();
		await act(async () => {
			root.render(
				<HeaderToggle
					label="No panel on this page"
					pressed={true}
					disabled={true}
					onToggle={onToggle}
					icon={<span data-testid="toggle-icon">Icon</span>}
					testId="panel-toggle"
					controls="thread-panel"
				/>,
			);
		});

		const btn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(btn?.getAttribute("aria-expanded")).toBe("true");
		expect(btn?.getAttribute("aria-disabled")).toBe("true");
		expect(btn?.hasAttribute("disabled")).toBe(false);
		expect(btn?.disabled).toBe(false);

		await act(async () => {
			btn?.click();
		});

		expect(onToggle).not.toHaveBeenCalled();
	});

	it("omits aria-controls when controls is omitted or empty, and shows label and shortcut kbd keys in Hint", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.now() + 1_000);

		await act(async () => {
			root.render(
				<HeaderToggle
					label="Open the panel"
					keys={["Ctrl", "Alt", "B"]}
					pressed={false}
					onToggle={vi.fn()}
					icon={<span data-testid="toggle-icon">Icon</span>}
					testId="panel-toggle"
					controls=""
				/>,
			);
		});

		const btn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(btn?.hasAttribute("aria-controls")).toBe(false);
		expect(btn?.hasAttribute("aria-disabled")).toBe(false);

		await act(async () => {
			btn?.dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			vi.advanceTimersByTime(400);
		});

		const hint = document.querySelector('[data-testid="hint"]');
		expect(hint).not.toBeNull();
		expect(hint?.textContent).toContain("Open the panel");
		expect(
			Array.from(hint?.querySelectorAll("kbd") ?? []).map((k) => k.textContent),
		).toEqual(["Ctrl", "Alt", "B"]);

		await act(async () => {
			btn?.dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					pointerType: "mouse",
					relatedTarget: document.body,
				}),
			);
		});
		expect(document.querySelector('[data-testid="hint"]')).toBeNull();

		await act(async () => {
			btn?.focus();
		});
		const focusedHint = document.querySelector('[data-testid="hint"]');
		expect(focusedHint).not.toBeNull();
		expect(focusedHint?.textContent).toContain("Open the panel");
		expect(
			Array.from(focusedHint?.querySelectorAll("kbd") ?? []).map(
				(k) => k.textContent,
			),
		).toEqual(["Ctrl", "Alt", "B"]);

		await act(async () => {
			root.render(
				<HeaderToggle
					label="Open the panel"
					pressed={false}
					onToggle={vi.fn()}
					icon={<span data-testid="toggle-icon">Icon</span>}
					testId="panel-toggle"
				/>,
			);
		});
		expect(btn?.hasAttribute("aria-controls")).toBe(false);
	});
});
