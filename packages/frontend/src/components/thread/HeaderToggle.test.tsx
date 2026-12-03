// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeaderToggle } from "./HeaderToggle";

const hintSpy = vi.hoisted(() => vi.fn());

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({
		children,
		label,
		keys,
	}: {
		children: React.ReactNode;
		label: string;
		keys?: string[];
	}) => {
		hintSpy({ label, keys });
		return children;
	},
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("HeaderToggle", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		hintSpy.mockClear();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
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

	it("omits aria-controls when controls is omitted or empty, and passes keys to Hint", async () => {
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
		expect(hintSpy).toHaveBeenCalledWith({
			label: "Open the panel",
			keys: ["Ctrl", "Alt", "B"],
		});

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
