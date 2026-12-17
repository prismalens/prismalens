// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRef } from "@/components/incidents/record-context";
import { useRightPanelControl } from "@/components/shell/LayoutToggles";
import { PanelShell, RightPanel } from "@/components/shell/PanelShell";
import type { MenuThread } from "@/components/shell/ThreadMenu";
import { runAppCommand, useAppCommand } from "@/lib/app-commands";
import { type ApiRequest, renderWithApp } from "@/test/render";
import { IncidentHeader } from "./IncidentHeader";

vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		params,
		...props
	}: {
		children: React.ReactNode;
		to?: string;
		params?: unknown;
	}) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
	useNavigate: () => vi.fn(),
	useSearch: () => ({}),
}));

vi.mock("@/hooks/use-page-title", () => ({
	usePageTitle: () => {},
}));

vi.mock("@/hooks/use-escape-back", () => ({
	useEscapeBack: () => {},
}));

vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/components/kit/Surface", () => ({
	Surface: ({ children }: { children?: React.ReactNode }) => (
		<div>{children}</div>
	),
	// Offers the thread section's Rename as a button, as the ⋯ menu would.
	SurfaceMore: ({
		lead,
	}: {
		lead?: readonly { ctx: { rename?: () => void } }[];
	}) => (
		<button
			type="button"
			data-testid="menu-rename"
			onClick={() => lead?.[0]?.ctx.rename?.()}
		>
			Rename
		</button>
	),
}));

const menu = vi.hoisted(() => ({ real: false }));
const stubCtx = () => ({ ctx: {}, dialog: null });
// Most tests stub the thread menu; the rename test switches in the real one.
vi.mock("@/components/shell/ThreadMenu", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("@/components/shell/ThreadMenu")>();
	return {
		...original,
		useThreadCtx: (...args: Parameters<typeof original.useThreadCtx>) =>
			(menu.real ? original.useThreadCtx : stubCtx)(...args),
	};
});

const makeIncident = (
	overrides: Partial<IncidentWithRelations> = {},
): IncidentWithRelations =>
	({
		id: "inc-1",
		number: 42,
		title: "API Gateway 502s",
		status: "investigating",
		severity: "sev1",
		actualCause: null,
		actualCauseCategory: null,
		alerts: [],
		investigations: [],
		tags: [],
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	}) as unknown as IncidentWithRelations;

function PanelHarness({
	incident,
	registerControl,
}: {
	incident: IncidentWithRelations;
	registerControl: boolean;
}) {
	const [open, setOpen] = useState(false);
	useRightPanelControl(
		registerControl
			? {
					open,
					toggle: () => setOpen(true),
					disabled: true,
					controls: "harness-panel",
				}
			: null,
	);
	useAppCommand("rightPanel", () => setOpen(true), !registerControl);
	return (
		<PanelShell>
			<IncidentHeader incident={incident} view="Run 1" />
			<RightPanel
				open={open}
				label="Harness panel"
				onClose={() => setOpen(false)}
			>
				<div data-testid="harness-panel-content">Harness panel content</div>
			</RightPanel>
		</PanelShell>
	);
}

describe("IncidentHeader", () => {
	let width = 1440;
	let realMatchMedia: typeof window.matchMedia;

	beforeEach(() => {
		menu.real = false;
		width = 1440;
		window.localStorage.clear();
		realMatchMedia = window.matchMedia;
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
				addEventListener: () => {},
				removeEventListener: () => {},
			};
		}) as unknown as typeof window.matchMedia;
	});

	afterEach(() => {
		window.matchMedia = realMatchMedia;
	});

	it("renders panel-toggle button when details prop is passed, clicking toggles panel", async () => {
		const onToggle = vi.fn();
		const incident = makeIncident();

		const { container } = await renderWithApp(
			<IncidentHeader
				incident={incident}
				view="Run 1"
				details={{
					open: false,
					onToggle,
					label: "Open the panel",
					flagged: 0,
					warns: [],
				}}
			/>,
		);

		const toggleBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");

		await act(async () => {
			toggleBtn?.click();
		});

		expect(onToggle).toHaveBeenCalledTimes(1);
	});

	it("hides panel-toggle in the desktop header when details.open is true, and keeps it open on a phone", async () => {
		const onToggle = vi.fn();
		const incident = makeIncident();
		const props = {
			incident,
			view: "Run 1",
			details: {
				open: true,
				onToggle,
				label: "Close the panel",
				flagged: 0,
				warns: [],
			},
		};

		const desk = await renderWithApp(<IncidentHeader {...props} />);
		expect(
			desk.container.querySelector('[data-testid="panel-toggle"]'),
		).toBeNull();
		expect(
			desk.container.querySelector('[data-testid="layout-toggles"]'),
		).toBeNull();

		width = 390;
		const phone = await renderWithApp(<IncidentHeader {...props} />);
		const toggleBtn = phone.container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn?.getAttribute("aria-label")).toBe("Close the panel");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
		expect(toggleBtn?.getAttribute("aria-controls")).toBe("run-details");
	});

	it("keeps the panel closed when clicking inert panel-toggle with no registered control, while rightPanel command still opens it", async () => {
		const incident = makeIncident();

		const { container } = await renderWithApp(
			<PanelHarness incident={incident} registerControl={false} />,
		);

		const toggleBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn?.getAttribute("aria-label")).toBe("No panel on this page");
		expect(toggleBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.hasAttribute("disabled")).toBe(false);
		expect(toggleBtn?.hasAttribute("aria-controls")).toBe(false);
		expect(document.querySelector('[data-testid="panel-right"]')).toBeNull();
		expect(
			document.querySelector('[data-testid="harness-panel-content"]'),
		).toBeNull();

		await act(async () => {
			toggleBtn?.click();
		});

		expect(document.querySelector('[data-testid="panel-right"]')).toBeNull();
		expect(
			document.querySelector('[data-testid="harness-panel-content"]'),
		).toBeNull();
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.getAttribute("aria-label")).toBe("No panel on this page");
		expect(toggleBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(toggleBtn?.hasAttribute("disabled")).toBe(false);
		expect(toggleBtn?.hasAttribute("aria-controls")).toBe(false);

		let ran = false;
		await act(async () => {
			ran = runAppCommand("rightPanel");
		});
		expect(ran).toBe(true);
		const panel = document.querySelector('[data-testid="panel-right"]');
		const content = document.querySelector(
			'[data-testid="harness-panel-content"]',
		);
		expect(panel).not.toBeNull();
		expect(content?.textContent).toBe("Harness panel content");
		expect(panel?.contains(content)).toBe(true);
	});

	it("keeps the panel closed when clicking inert panel-toggle with a disabled control", async () => {
		const incident = makeIncident();

		const { container } = await renderWithApp(
			<PanelHarness incident={incident} registerControl={true} />,
		);

		const toggleBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="panel-toggle"]',
		);
		expect(toggleBtn).not.toBeNull();
		expect(toggleBtn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(toggleBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.getAttribute("aria-controls")).toBe("harness-panel");
		expect(toggleBtn?.hasAttribute("disabled")).toBe(false);
		expect(document.querySelector('[data-testid="panel-right"]')).toBeNull();
		expect(
			document.querySelector('[data-testid="harness-panel-content"]'),
		).toBeNull();

		await act(async () => {
			toggleBtn?.click();
		});

		expect(document.querySelector('[data-testid="panel-right"]')).toBeNull();
		expect(
			document.querySelector('[data-testid="harness-panel-content"]'),
		).toBeNull();
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.getAttribute("aria-label")).toBe("Open the panel");
		expect(toggleBtn?.getAttribute("aria-disabled")).toBe("true");
		expect(toggleBtn?.getAttribute("aria-controls")).toBe("harness-panel");
		expect(toggleBtn?.hasAttribute("disabled")).toBe(false);
	});
	it("names where a merged incident went", async () => {
		const { container } = await renderWithApp(
			<IncidentHeader
				incident={makeIncident({
					status: "closed",
					mergedIntoId: "inc-9",
					mergedInto: {
						id: "inc-9",
						number: 9,
					} as IncidentWithRelations["mergedInto"],
				})}
				view="Run 1"
			/>,
		);
		const state = container.querySelector('[data-testid="header-state"]');
		expect(state?.textContent).toBe("Merged into INC-9");
		expect(state?.getAttribute("href")).toBe("/incidents/$id/conversation");
	});

	it("offers no Resolve on an open incident and no Reopen on an ended one", async () => {
		const actions = async (status: "investigating" | "resolved") => {
			const { container } = await renderWithApp(
				<IncidentHeader incident={makeIncident({ status })} view="Run 1" />,
			);
			return Array.from(container.querySelectorAll("button"), (b) =>
				b.textContent?.trim(),
			).filter((t) => t === "Resolve" || t === "Reopen");
		};
		expect(await actions("investigating")).toEqual([]);
		expect(await actions("resolved")).toEqual([]);
	});

	it("reads Alerts cleared on an incident whose alerts cleared", async () => {
		const { container } = await renderWithApp(
			<IncidentHeader
				incident={makeIncident({ status: "resolved" })}
				view="Run 1"
			/>,
		);
		expect(
			container.querySelector('[data-testid="header-state"]')?.textContent,
		).toBe("Alerts cleared");
	});

	describe("run switcher and title", () => {
		const runRef = (id: string) =>
			({
				id,
				kind: "report",
				status: "completed",
				createdAt: "2026-10-09T12:00:00.000Z",
			}) as unknown as RunRef;
		const renderRuns = (runs: RunRef[]) =>
			renderWithApp(
				<IncidentHeader
					incident={makeIncident()}
					view="Run 1"
					runs={runs}
					current={runs[0]?.id}
				/>,
			);

		it("shows the Runs control with two runs", async () => {
			const { container } = await renderRuns([
				runRef("run-2"),
				runRef("run-1"),
			]);
			expect(
				container.querySelector('[data-testid="runs-menu"]'),
			).not.toBeNull();
		});

		it("hides the Runs control with one run", async () => {
			const { container } = await renderRuns([runRef("run-1")]);
			expect(container.querySelector('[data-testid="runs-menu"]')).toBeNull();
		});

		it("renders the incident title as plain text, not inside a link", async () => {
			const { container } = await renderRuns([runRef("run-1")]);
			const title = container.querySelector('[data-testid="crumb-incident"]');
			expect(title?.textContent).toBe("API Gateway 502s");
			expect(title?.closest("a")).toBeNull();
		});
	});

	describe("rename dialog", () => {
		const menuThread = (id: string, title: string): MenuThread => ({
			id,
			title,
			status: "completed",
			incidentId: "inc-1",
			scheduleId: null,
			repositoryId: null,
			settledAt: null,
			pinnedAt: null,
			archivedAt: null,
		});
		const header = (thread?: MenuThread) => (
			<IncidentHeader incident={makeIncident()} view="Run 1" thread={thread} />
		);

		it("renames the thread it was opened for after the header's thread changes", async () => {
			menu.real = true;
			const renames: unknown[] = [];
			const app = await renderWithApp(header(menuThread("thr-a", "Alpha")), {
				api: {
					"operator.whoami": { via: "local", scopes: [], reason: null },
					"threads.rename": ({ params, body }: ApiRequest) => {
						renames.push({ ...params, ...(body as object) });
						return {};
					},
				},
			});

			await act(async () => {
				app.container
					.querySelector<HTMLButtonElement>('[data-testid="menu-rename"]')
					?.click();
			});
			const input = document.querySelector<HTMLInputElement>(
				'input[aria-label="Thread name"]',
			);
			expect(input?.value).toBe("Alpha");

			await app.rerender(header(undefined));
			await app.rerender(header(menuThread("thr-b", "Beta")));

			await act(async () => {
				const field = document.querySelector<HTMLInputElement>(
					'input[aria-label="Thread name"]',
				);
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(field, "Alpha renamed");
				field?.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await act(async () => {
				document
					.querySelector("form")
					?.dispatchEvent(
						new Event("submit", { bubbles: true, cancelable: true }),
					);
			});

			expect(renames).toEqual([{ id: "thr-a", title: "Alpha renamed" }]);
		});
	});
});
