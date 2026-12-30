// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRightPanelControl } from "@/components/shell/LayoutToggles";
import { PanelShell, RightPanel } from "@/components/shell/PanelShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { PaneCtx } from "./pane.actions";
import type { PanelId, PanelTab } from "./panel-model";
import { ThreadSidePanel } from "./ThreadSidePanel";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function PanelHarness({
	tabs,
	onClose,
}: {
	tabs: PanelTab[];
	onClose: () => void;
}) {
	useRightPanelControl({
		open: true,
		toggle: onClose,
		controls: "thread-panel",
		phone: true,
	});
	return (
		<TooltipProvider>
			<PanelShell>
				<RightPanel open label="Thread panel" onClose={onClose}>
					<ThreadSidePanel
						tabs={tabs}
						tab={tabs[0]?.id ?? null}
						onTab={vi.fn()}
						onClose={onClose}
						content={<div>Panel content</div>}
					/>
				</RightPanel>
			</PanelShell>
		</TooltipProvider>
	);
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("ThreadSidePanel (#1024)", () => {
	it("renders a tablist with both tabs, aria-selected on the shown one, and a press calls onTab with its id", async () => {
		const onTab = vi.fn();
		const tabs: PanelTab[] = [
			{ id: "pull-requests", label: "Pull requests" },
			{ id: "changes", label: "Changes" },
		];
		await act(async () => {
			root.render(
				<ThreadSidePanel
					tabs={tabs}
					tab="pull-requests"
					onTab={onTab}
					onClose={vi.fn()}
					content={<div>Thread content</div>}
				/>,
			);
		});
		const tablist = container.querySelector('[role="tablist"]');
		expect(tablist).not.toBeNull();
		const tabButtons = container.querySelectorAll('[role="tab"]');
		expect(tabButtons).toHaveLength(2);
		expect(tabButtons[0]?.getAttribute("aria-selected")).toBe("true");
		expect(tabButtons[1]?.getAttribute("aria-selected")).toBe("false");

		// Radix tabs activate on mousedown, not click.
		await act(async () => {
			tabButtons[1]?.dispatchEvent(
				new MouseEvent("mousedown", { bubbles: true, button: 0 }),
			);
		});
		expect(onTab).toHaveBeenCalledWith("changes");
	});

	it("renders no role tablist and an h2 with that tab's label when given one tab", async () => {
		const tabs: PanelTab[] = [{ id: "pull-requests", label: "Pull requests" }];
		await act(async () => {
			root.render(
				<ThreadSidePanel
					tabs={tabs}
					tab="pull-requests"
					onTab={vi.fn()}
					onClose={vi.fn()}
					content={<div>Thread content</div>}
				/>,
			);
		});
		expect(container.querySelector('[role="tablist"]')).toBeNull();
		const h2 = container.querySelector("h2");
		expect(h2?.textContent).toBe("Pull requests");
	});

	it("offers a tab's menu on the heading when it is the only one", async () => {
		const closeTab = vi.fn();
		const ctx: PaneCtx = {
			show: vi.fn(),
			tile: vi.fn(),
			close: vi.fn(),
			closeTab,
			closeOthers: vi.fn(),
			move: vi.fn(),
			widen: vi.fn(),
			link: "/threads/t1?panel=sub-agents",
			facts: { is: { shown: true } },
		};
		await act(async () => {
			root.render(
				<TooltipProvider>
					<ThreadSidePanel
						tabs={[{ id: "sub-agents", label: "Sub-agents" }]}
						tab="sub-agents"
						onTab={vi.fn()}
						onClose={vi.fn()}
						paneCtx={() => ctx}
						content={<div>Agents</div>}
					/>
				</TooltipProvider>,
			);
		});
		await act(async () => {
			container.querySelector("h2")?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		const item = await vi.waitFor(() => {
			const found = [
				...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
			].find((el) => el.textContent?.trim() === "Close");
			if (!found) throw new Error("no Close row");
			return found;
		});
		await act(async () => item.click());
		expect(closeTab).toHaveBeenCalledTimes(1);
	});

	it("calls onClose when Escape key is pressed, not for the Escape an input method takes", async () => {
		const onClose = vi.fn();
		const tabs: PanelTab[] = [
			{ id: "pull-requests", label: "Pull requests" },
			{ id: "changes", label: "Changes" },
		];
		await act(async () => {
			root.render(
				<ThreadSidePanel
					tabs={tabs}
					tab="pull-requests"
					onTab={vi.fn()}
					onClose={onClose}
					content={<div>Thread content</div>}
				/>,
			);
		});
		const panelEl = container.querySelector("#thread-panel");
		await act(async () => {
			panelEl?.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					isComposing: true,
				}),
			);
		});
		expect(onClose).not.toHaveBeenCalled();
		await act(async () => {
			panelEl?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
			);
		});
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("shows a flagged count of 2 after the Report tab's label", async () => {
		const tabs: PanelTab[] = [
			{ id: "kind", label: "Report", flagged: 2 },
			{ id: "pull-requests", label: "Pull requests" },
		];
		await act(async () => {
			root.render(
				<ThreadSidePanel
					tabs={tabs}
					tab="kind"
					onTab={vi.fn()}
					onClose={vi.fn()}
					content={<div>Report content</div>}
				/>,
			);
		});
		const kindTab = container.querySelector('[data-testid="panel-tab-kind"]');
		expect(kindTab?.textContent).toBe("Report2");
	});

	it("renders panel-toggle and no close X on desktop, and keeps closeTestId on a phone, with data-title-row on both top rows", async () => {
		let width = 1440;
		const listeners = new Set<() => void>();
		const realMatchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => {
			const min = /min-width:\s*(\d+)px/.exec(query);
			const max = /max-width:\s*(\d+)px/.exec(query);
			return {
				get matches() {
					return (
						(!min || width >= Number(min[1])) &&
						(!max || width <= Number(max[1]))
					);
				},
				media: query,
				addEventListener: (_: string, l: () => void) => listeners.add(l),
				removeEventListener: (_: string, l: () => void) => listeners.delete(l),
			};
		}) as unknown as typeof window.matchMedia;

		const onClose = vi.fn();

		try {
			const oneTab: PanelTab[] = [
				{ id: "pull-requests", label: "Pull requests" },
			];
			const twoTabs: PanelTab[] = [
				{ id: "pull-requests", label: "Pull requests" },
				{ id: "changes", label: "Changes" },
			];

			await act(async () => {
				root.render(<PanelHarness tabs={oneTab} onClose={onClose} />);
			});
			const singlePanel = document.querySelector(
				'[data-testid="thread-panel"]',
			);
			expect(singlePanel?.querySelector("[data-title-row]")).not.toBeNull();
			expect(
				singlePanel?.querySelector('[data-testid="thread-panel-close"]'),
			).toBeNull();
			const singleToggle = singlePanel?.querySelector<HTMLButtonElement>(
				'[data-testid="panel-toggle"]',
			);
			expect(singleToggle).not.toBeNull();
			expect(singleToggle?.getAttribute("aria-label")).toBe("Close the panel");

			await act(async () => {
				root.render(<PanelHarness tabs={twoTabs} onClose={onClose} />);
			});
			const multiPanel = document.querySelector('[data-testid="thread-panel"]');
			expect(multiPanel?.querySelector("[data-title-row]")).not.toBeNull();
			expect(
				multiPanel?.querySelector('[data-testid="thread-panel-close"]'),
			).toBeNull();
			const multiToggle = multiPanel?.querySelector<HTMLButtonElement>(
				'[data-testid="panel-toggle"]',
			);
			expect(multiToggle).not.toBeNull();
			await act(async () => {
				multiToggle?.click();
			});
			expect(onClose).toHaveBeenCalledTimes(1);

			width = 390;
			await act(async () => {
				for (const l of Array.from(listeners)) l();
			});
			const phonePanel = document.querySelector('[data-testid="thread-panel"]');
			expect(
				phonePanel?.querySelector('[data-testid="panel-toggle"]'),
			).toBeNull();
			const phoneClose = phonePanel?.querySelector<HTMLButtonElement>(
				'[data-testid="thread-panel-close"]',
			);
			expect(phoneClose).not.toBeNull();
			await act(async () => {
				phoneClose?.click();
			});
			expect(onClose).toHaveBeenCalledTimes(2);
		} finally {
			window.matchMedia = realMatchMedia;
		}
	});

	it("a tab's context menu runs its pane action for that tab: Close others on Changes closes the others of Changes", async () => {
		const closeOthers = vi.fn();
		const asked: PanelId[] = [];
		const paneCtx = (id: PanelId): PaneCtx => {
			asked.push(id);
			return {
				show: vi.fn(),
				tile: vi.fn(),
				close: vi.fn(),
				closeTab: vi.fn(),
				closeOthers: () => closeOthers(id),
				move: vi.fn(),
				widen: vi.fn(),
				link: `/threads/t1?pane=${id}`,
				facts: { is: { shown: id === "pull-requests", others: true } },
			};
		};
		const tabs: PanelTab[] = [
			{ id: "pull-requests", label: "Pull requests" },
			{ id: "changes", label: "Changes" },
		];
		await act(async () => {
			root.render(
				<TooltipProvider>
					<ThreadSidePanel
						tabs={tabs}
						tab="pull-requests"
						onTab={vi.fn()}
						onClose={vi.fn()}
						paneCtx={paneCtx}
						content={<div>Thread content</div>}
					/>
				</TooltipProvider>,
			);
		});
		const changes = container.querySelector(
			'[data-testid="panel-tab-changes"]',
		);
		await act(async () => {
			changes?.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: 10,
					clientY: 10,
				}),
			);
		});
		const item = await vi.waitFor(() => {
			const found = [
				...document.querySelectorAll('[role="menu"] [role="menuitem"]'),
			].find((el) => el.textContent?.trim() === "Close others");
			expect(found?.textContent?.trim()).toBe("Close others");
			return found as HTMLElement;
		});
		await act(async () => item.click());
		expect(closeOthers.mock.calls).toEqual([["changes"]]);
		expect(asked).toContain("changes");
	});
});
