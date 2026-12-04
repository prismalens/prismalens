// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { appFacts, runAppCommand, useAppCommand } from "@/lib/app-commands";
import { LayoutToggles, useRightPanelControl } from "./LayoutToggles";

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: ReactNode }) => children,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let width = 1440;
const mediaListeners = new Set<() => void>();

function matches(query: string): boolean {
	const min = /min-width:\s*(\d+)px/.exec(query);
	const max = /max-width:\s*(\d+)px/.exec(query);
	return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
}

function PanelOwner({
	open,
	disabled = false,
	controls = "thread-panel",
	phone,
	onToggle,
}: {
	open: boolean;
	disabled?: boolean;
	controls?: string;
	phone?: boolean;
	onToggle: () => void;
}) {
	useRightPanelControl({ open, toggle: onToggle, disabled, controls, phone });
	return null;
}

function TerminalHarness() {
	const { bottomPanel, setBottomPanel } = useLayoutPrefs();
	useAppCommand("terminal", () => setBottomPanel(!bottomPanel));
	return null;
}

describe("LayoutToggles and useRightPanelControl", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		width = 1440;
		mediaListeners.clear();
		window.matchMedia = ((query: string) => ({
			get matches() {
				return matches(query);
			},
			media: query,
			addEventListener: (_: string, l: () => void) => mediaListeners.add(l),
			removeEventListener: (_: string, l: () => void) =>
				mediaListeners.delete(l),
		})) as unknown as typeof window.matchMedia;
		window.localStorage.clear();
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(async () => {
		await act(async () => root.unmount());
		container.remove();
	});

	it("renders nothing on a phone viewport", async () => {
		width = 390;
		await act(async () => {
			root.render(<LayoutToggles />);
		});
		expect(
			container.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();
		expect(container.innerHTML).toBe("");
	});

	it("renders nothing on a phone viewport when the mounted right panel control does not opt into phone", async () => {
		width = 390;
		await act(async () => {
			root.render(
				<>
					<TerminalHarness />
					<PanelOwner open={false} controls="thread-panel" onToggle={vi.fn()} />
					<LayoutToggles />
				</>,
			);
		});
		expect(
			container.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();
		expect(container.innerHTML).toBe("");
	});

	it("renders only panel-toggle on a phone viewport when the mounted control has phone: true", async () => {
		width = 390;
		const toggle = vi.fn();
		await act(async () => {
			root.render(
				<>
					<TerminalHarness />
					<PanelOwner
						open={false}
						controls="run-details"
						phone={true}
						onToggle={toggle}
					/>
					<LayoutToggles />
				</>,
			);
		});

		expect(
			container.querySelector('[data-testid="layout-toggles"]'),
		).not.toBeNull();
		expect(
			container.querySelector('[data-testid="terminal-toggle"]'),
		).toBeNull();
		const panelBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(panelBtn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(panelBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(panelBtn?.getAttribute("aria-controls")).toBe("run-details");

		await act(async () => {
			panelBtn?.click();
		});
		expect(toggle).toHaveBeenCalledTimes(1);

		await act(async () => {
			root.render(
				<>
					<TerminalHarness />
					<PanelOwner
						open={true}
						controls="run-details"
						phone={true}
						onToggle={toggle}
					/>
					<LayoutToggles />
				</>,
			);
		});
		expect(panelBtn?.getAttribute("aria-label")).toBe("Close the panel");
		expect(panelBtn?.getAttribute("aria-expanded")).toBe("true");

		await act(async () => {
			root.render(
				<>
					<TerminalHarness />
					<PanelOwner
						open={true}
						controls="run-details"
						phone={false}
						onToggle={toggle}
					/>
					<LayoutToggles />
				</>,
			);
		});
		expect(
			container.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();
		expect(container.innerHTML).toBe("");
	});

	it("renders terminal-toggle and inert panel-toggle when no right panel control is mounted", async () => {
		await act(async () => {
			root.render(
				<>
					<TerminalHarness />
					<LayoutToggles />
				</>,
			);
		});

		expect(
			container.querySelector('[data-testid="layout-toggles"]'),
		).not.toBeNull();
		const termBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="terminal-toggle"]',
		);
		expect(termBtn?.getAttribute("aria-label")).toBe("Show the terminal");
		expect(termBtn?.getAttribute("aria-controls")).toBe("bottom");
		expect(termBtn?.getAttribute("aria-expanded")).toBe("false");

		const panelBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(panelBtn?.getAttribute("aria-label")).toBe("No panel on this page");
		expect(panelBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(panelBtn?.hasAttribute("disabled")).toBe(false);
		expect(panelBtn?.hasAttribute("aria-controls")).toBe(false);
		expect(runAppCommand("rightPanel")).toBe(false);
		expect(appFacts().is.rightPanel).toBeUndefined();

		await act(async () => {
			termBtn?.click();
		});
		expect(termBtn?.getAttribute("aria-label")).toBe("Hide the terminal");
		expect(termBtn?.getAttribute("aria-expanded")).toBe("true");

		// Reset bottomPanel state for subsequent tests.
		await act(async () => {
			termBtn?.click();
		});
		expect(termBtn?.getAttribute("aria-label")).toBe("Show the terminal");
	});

	it("drives panel-toggle and rightPanel command from useRightPanelControl, and resets on unmount", async () => {
		const toggle = vi.fn();
		await act(async () => {
			root.render(
				<>
					<PanelOwner open={false} controls="run-details" onToggle={toggle} />
					<LayoutToggles />
				</>,
			);
		});

		const panelBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(panelBtn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(panelBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(panelBtn?.getAttribute("aria-controls")).toBe("run-details");
		expect(panelBtn?.hasAttribute("aria-disabled")).toBe(false);
		expect(appFacts().is.rightPanel).toBe(true);

		await act(async () => {
			panelBtn?.click();
		});
		expect(toggle).toHaveBeenCalledTimes(1);

		expect(runAppCommand("rightPanel")).toBe(true);
		expect(toggle).toHaveBeenCalledTimes(2);

		await act(async () => {
			root.render(
				<>
					<PanelOwner open={true} controls="run-details" onToggle={toggle} />
					<LayoutToggles />
					<LayoutToggles place="panel" />
				</>,
			);
		});
		const panelPlacementBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(panelPlacementBtn?.getAttribute("aria-label")).toBe(
			"Close the panel",
		);
		expect(panelPlacementBtn?.getAttribute("aria-expanded")).toBe("true");

		await act(async () => {
			root.render(
				<>
					<PanelOwner
						open={true}
						disabled={true}
						controls="run-details"
						onToggle={toggle}
					/>
					<LayoutToggles />
					<LayoutToggles place="panel" />
				</>,
			);
		});
		expect(panelPlacementBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(runAppCommand("rightPanel")).toBe(false);
		await act(async () => {
			panelPlacementBtn?.click();
		});
		expect(toggle).toHaveBeenCalledTimes(2);

		await act(async () => {
			root.render(
				<>
					{null}
					<LayoutToggles />
				</>,
			);
		});
		const resetBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(resetBtn?.getAttribute("aria-label")).toBe("No panel on this page");
		expect(resetBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(runAppCommand("rightPanel")).toBe(false);
	});

	it("hides header placement on desktop while open, and renders panel placement only on desktop", async () => {
		const toggle = vi.fn();
		await act(async () => {
			root.render(
				<>
					<PanelOwner
						open={true}
						controls="thread-panel"
						phone={true}
						onToggle={toggle}
					/>
					<div data-testid="header-host">
						<LayoutToggles />
					</div>
					<div data-testid="panel-host">
						<LayoutToggles place="panel" />
					</div>
				</>,
			);
		});

		const headerHost = container.querySelector('[data-testid="header-host"]');
		const panelHost = container.querySelector('[data-testid="panel-host"]');
		expect(
			headerHost?.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();
		expect(
			panelHost?.querySelector('[data-testid="terminal-toggle"]'),
		).not.toBeNull();
		const panelBtn = panelHost?.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(panelBtn?.getAttribute("aria-label")).toBe("Close the panel");
		expect(panelBtn?.getAttribute("aria-expanded")).toBe("true");
		await act(async () => {
			panelBtn?.click();
		});
		expect(toggle).toHaveBeenCalledTimes(1);

		width = 390;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		expect(
			headerHost?.querySelector('[data-testid="panel-toggle"]'),
		).not.toBeNull();
		expect(
			panelHost?.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();
	});

	it("focuses panel-toggle on the next animation frame when closing drops focus, without stealing connected focus", async () => {
		const nextFrame = () =>
			new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		const renderState = (open: boolean) =>
			act(async () => {
				root.render(
					<>
						<button type="button" data-testid="outside-btn">
							Outside
						</button>
						<PanelOwner
							open={open}
							controls="thread-panel"
							onToggle={vi.fn()}
						/>
						<LayoutToggles />
						{open && (
							<div data-testid="fake-panel">
								<button type="button" data-testid="inside-btn">
									Inside
								</button>
								<LayoutToggles place="panel" />
							</div>
						)}
					</>,
				);
			});

		// Case 1: focus inside the closing panel is disconnected on close -> moves to panel-toggle.
		await renderState(true);
		const inside = container.querySelector<HTMLButtonElement>(
			'[data-testid="inside-btn"]',
		);
		inside?.focus();
		expect(document.activeElement).toBe(inside);
		await renderState(false);
		await nextFrame();
		const headerToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(document.activeElement).toBe(headerToggle);

		// Case 2: focus on a connected outside control stays put when the panel closes.
		await renderState(true);
		const outside = container.querySelector<HTMLButtonElement>(
			'[data-testid="outside-btn"]',
		);
		outside?.focus();
		expect(document.activeElement).toBe(outside);
		await renderState(false);
		await nextFrame();
		expect(document.activeElement).toBe(outside);
	});
});
