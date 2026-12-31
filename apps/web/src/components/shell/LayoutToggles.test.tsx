// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutPrefs } from "@/hooks/use-layout-prefs";
import { appFacts, runAppCommand, useAppCommand } from "@/lib/app-commands";
import { LayoutToggles, useRightPanelControl } from "./LayoutToggles";
import { PanelShell, RightPanel, useRightPanelWidth } from "./PanelShell";

const hintCalls = vi.hoisted(
	() => [] as Array<{ label: string; keys: string[] | undefined }>,
);

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({
		label,
		keys,
		children,
	}: {
		label: string;
		keys?: string[];
		children: ReactNode;
	}) => {
		hintCalls.push({ label, keys });
		return children;
	},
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

function WidthProbe({
	onSetFull,
}: {
	onSetFull: (fn: (full: boolean) => void) => void;
}) {
	const w = useRightPanelWidth();
	onSetFull(w.setFull);
	return null;
}

describe("LayoutToggles and useRightPanelControl", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		width = 1440;
		hintCalls.length = 0;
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
		delete window.prismalensDesktop;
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

	it("focuses panel-toggle on the next animation frame when opening drops focus, without stealing on mount or connected focus", async () => {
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
						<div data-testid="header-host">
							<LayoutToggles />
						</div>
						{open && (
							<div data-testid="panel-host">
								<LayoutToggles place="panel" />
							</div>
						)}
					</>,
				);
			});

		// Initial mount with open={true} must not steal focus onto panel-toggle.
		(document.activeElement as HTMLElement | null)?.blur?.();
		await renderState(true);
		await nextFrame();
		const mountedPanelToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-host"] [data-testid="panel-toggle"]',
		);
		expect(mountedPanelToggle).not.toBeNull();
		expect(document.activeElement).not.toBe(mountedPanelToggle);

		// Opening while header panel-toggle had focus unmounts it and moves focus to panel's toggle.
		await renderState(false);
		const headerToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="header-host"] [data-testid="panel-toggle"]',
		);
		headerToggle?.focus();
		expect(document.activeElement).toBe(headerToggle);
		await renderState(true);
		await nextFrame();
		const panelToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-host"] [data-testid="panel-toggle"]',
		);
		expect(document.activeElement).toBe(panelToggle);

		// Opening while an outside control is focused keeps focus there.
		await renderState(false);
		const outside = container.querySelector<HTMLButtonElement>(
			'[data-testid="outside-btn"]',
		);
		outside?.focus();
		expect(document.activeElement).toBe(outside);
		await renderState(true);
		await nextFrame();
		expect(document.activeElement).toBe(outside);
	});

	it("loads key hints after first paint so initial render passes undefined keys and updates once resolved", async () => {
		act(() => {
			root.render(
				<>
					<PanelOwner open={false} controls="thread-panel" onToggle={vi.fn()} />
					<LayoutToggles />
				</>,
			);
		});
		expect(hintCalls).toEqual([
			{ label: "Show the terminal", keys: undefined },
			{ label: "No panel on this page", keys: undefined },
			{ label: "Show the terminal", keys: undefined },
			{ label: "Open the panel", keys: undefined },
		]);

		hintCalls.length = 0;
		await act(async () => {
			await vi.dynamicImportSettled();
		});
		expect(hintCalls).toContainEqual({
			label: "Show the terminal",
			keys: ["Ctrl", "`"],
		});
		expect(hintCalls).toContainEqual({
			label: "Open the panel",
			keys: ["Ctrl", "Alt", "B"],
		});

		// Without a right panel control, panel-toggle stays without keys even after load.
		hintCalls.length = 0;
		await act(async () => {
			root.render(<LayoutToggles />);
			await vi.dynamicImportSettled();
		});
		expect(hintCalls.at(-1)).toEqual({
			label: "No panel on this page",
			keys: undefined,
		});
	});

	it("keeps toggles in the header when floating in the desktop app, unless expanded full-width", async () => {
		let setFullRef: ((full: boolean) => void) | null = null;
		const renderWithShell = async () => {
			await act(async () => {
				root.render(
					<PanelShell>
						<WidthProbe
							onSetFull={(fn) => {
								setFullRef = fn;
							}}
						/>
						<PanelOwner
							open={true}
							controls="thread-panel"
							onToggle={vi.fn()}
						/>
						<div data-testid="header-host">
							<LayoutToggles />
						</div>
						<RightPanel open label="Thread panel" onClose={vi.fn()}>
							<div data-testid="panel-host">
								<LayoutToggles place="panel" />
							</div>
						</RightPanel>
					</PanelShell>,
				);
			});
		};

		// 900px floating without desktop bridge: header hides, panel renders.
		width = 900;
		await renderWithShell();
		expect(
			container.querySelector(
				'[data-testid="header-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();
		expect(
			document.body.querySelector(
				'[data-testid="panel-host"] [data-testid="panel-toggle"]',
			),
		).not.toBeNull();

		// 900px floating with desktop bridge: header keeps toggles, panel hides.
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		await renderWithShell();
		const headerPanelToggle = container.querySelector(
			'[data-testid="header-host"] [data-testid="panel-toggle"]',
		);
		expect(headerPanelToggle?.getAttribute("aria-label")).toBe(
			"Close the panel",
		);
		expect(
			document.body.querySelector(
				'[data-testid="panel-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();

		// Expanded full-width at 900px in desktop app: no longer floating, so panel keeps toggles.
		await act(async () => {
			setFullRef?.(true);
		});
		expect(
			container.querySelector(
				'[data-testid="header-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();
		expect(
			document.body.querySelector(
				'[data-testid="panel-host"] [data-testid="panel-toggle"]',
			),
		).not.toBeNull();

		// Reset full and switch to 1440px (beside, not floating) in desktop app: panel keeps toggles.
		await act(async () => {
			setFullRef?.(false);
		});
		width = 1440;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		expect(
			container.querySelector(
				'[data-testid="header-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();
		expect(
			document.body.querySelector(
				'[data-testid="panel-host"] [data-testid="panel-toggle"]',
			),
		).not.toBeNull();
	});

	it("moves focus to the matching toggle when moving between header and panel without toggling open, and does not steal focus moved outside", async () => {
		const nextFrame = () =>
			new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		width = 900;
		await act(async () => {
			root.render(
				<PanelShell>
					<button type="button" data-testid="outside-btn">
						Outside
					</button>
					<PanelOwner open={true} controls="thread-panel" onToggle={vi.fn()} />
					<div data-testid="header-host">
						<LayoutToggles />
					</div>
					<RightPanel open label="Thread panel" onClose={vi.fn()}>
						<div data-testid="panel-host">
							<LayoutToggles place="panel" />
						</div>
					</RightPanel>
				</PanelShell>,
			);
		});

		const headerPanelToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="header-host"] [data-testid="panel-toggle"]',
		);
		expect(headerPanelToggle).not.toBeNull();
		headerPanelToggle?.focus();
		expect(document.activeElement).toBe(headerPanelToggle);

		// Dock the still-open panel by widening past floating -> header instance unmounts, panel instance mounts.
		width = 1440;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		await nextFrame();

		const dockedPanelToggle = document.body.querySelector<HTMLButtonElement>(
			'[data-testid="panel-host"] [data-testid="panel-toggle"]',
		);
		expect(
			container.querySelector(
				'[data-testid="header-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();
		expect(dockedPanelToggle).not.toBeNull();
		expect(document.activeElement).toBe(dockedPanelToggle);

		// Moving focus to a connected outside button must stay there when the toggles move to the panel.
		width = 900;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		const floatingHeaderToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="header-host"] [data-testid="panel-toggle"]',
		);
		floatingHeaderToggle?.focus();
		expect(document.activeElement).toBe(floatingHeaderToggle);

		const outside = container.querySelector<HTMLButtonElement>(
			'[data-testid="outside-btn"]',
		);
		outside?.focus();
		expect(document.activeElement).toBe(outside);

		width = 1440;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		await nextFrame();
		expect(document.activeElement).toBe(outside);

		// Blurring a still-connected toggle forgets it so even a later blur of the outside button does not return focus.
		await act(async () => {
			root.render(
				<>
					<button type="button" data-testid="outside-btn">
						Outside
					</button>
					<PanelOwner open={false} controls="thread-panel" onToggle={vi.fn()} />
					<LayoutToggles key="first" />
				</>,
			);
		});
		const firstToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		const freshOutside = container.querySelector<HTMLButtonElement>(
			'[data-testid="outside-btn"]',
		);
		firstToggle?.focus();
		expect(document.activeElement).toBe(firstToggle);
		freshOutside?.focus();
		expect(document.activeElement).toBe(freshOutside);
		await act(async () => {});
		freshOutside?.blur();
		await act(async () => {
			root.render(
				<>
					<button type="button" data-testid="outside-btn">
						Outside
					</button>
					<PanelOwner open={false} controls="thread-panel" onToggle={vi.fn()} />
					<LayoutToggles key="second" />
				</>,
			);
		});
		await nextFrame();
		const replacementToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(replacementToggle).not.toBeNull();
		expect(document.activeElement).not.toBe(replacementToggle);
	});

	it("moves focus to the matching terminal-toggle when moving between header and panel", async () => {
		const nextFrame = () =>
			new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		width = 900;
		await act(async () => {
			root.render(
				<PanelShell>
					<PanelOwner open={true} controls="thread-panel" onToggle={vi.fn()} />
					<div data-testid="header-host">
						<LayoutToggles />
					</div>
					<RightPanel open label="Thread panel" onClose={vi.fn()}>
						<div data-testid="panel-host">
							<LayoutToggles place="panel" />
						</div>
					</RightPanel>
				</PanelShell>,
			);
		});

		const headerTerminalToggle = container.querySelector<HTMLButtonElement>(
			'[data-testid="header-host"] [data-testid="terminal-toggle"]',
		);
		expect(headerTerminalToggle).not.toBeNull();
		headerTerminalToggle?.focus();
		expect(document.activeElement).toBe(headerTerminalToggle);

		width = 1440;
		await act(async () => {
			for (const l of Array.from(mediaListeners)) l();
		});
		await nextFrame();

		const dockedTerminalToggle = document.body.querySelector<HTMLButtonElement>(
			'[data-testid="panel-host"] [data-testid="terminal-toggle"]',
		);
		expect(
			container.querySelector(
				'[data-testid="header-host"] [data-testid="layout-toggles"]',
			),
		).toBeNull();
		expect(dockedTerminalToggle).not.toBeNull();
		expect(document.activeElement).toBe(dockedTerminalToggle);
	});

	it("updates key hints when shortcuts are remapped", async () => {
		await act(async () => {
			root.render(
				<>
					<PanelOwner open={false} controls="thread-panel" onToggle={vi.fn()} />
					<LayoutToggles />
				</>,
			);
			await vi.dynamicImportSettled();
		});

		const { setRemaps } = await import("@/lib/shortcuts");
		try {
			hintCalls.length = 0;
			await act(async () => {
				setRemaps({ "app.rightPanel": "Alt+Shift+Y" });
			});
			expect(hintCalls).toContainEqual({
				label: "Open the panel",
				keys: ["Alt", "Shift", "Y"],
			});
			expect(hintCalls).toContainEqual({
				label: "Show the terminal",
				keys: ["Ctrl", "`"],
			});

			hintCalls.length = 0;
			await act(async () => {
				setRemaps({});
			});
			expect(hintCalls).toContainEqual({
				label: "Open the panel",
				keys: ["Ctrl", "Alt", "B"],
			});
		} finally {
			await act(async () => {
				setRemaps({});
			});
		}
	});
});
