// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { IncidentWithRelations } from "@prismalens/contracts";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/test/render";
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
	SurfaceMore: () => null,
}));

vi.mock("./NoteDialog", () => ({
	NoteDialog: () => null,
}));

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

describe("IncidentHeader", () => {
	let width = 1440;
	let realMatchMedia: typeof window.matchMedia;

	beforeEach(() => {
		width = 1440;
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
				onResolve={vi.fn()}
				onReopen={vi.fn()}
				onEditCause={vi.fn()}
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
			onResolve: vi.fn(),
			onReopen: vi.fn(),
			onEditCause: vi.fn(),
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

	it("renders inert panel-toggle with aria-disabled when details prop is omitted", async () => {
		const incident = makeIncident();

		const { container, calls } = await renderWithApp(
			<IncidentHeader
				incident={incident}
				view="Run 1"
				onResolve={vi.fn()}
				onReopen={vi.fn()}
				onEditCause={vi.fn()}
			/>,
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

		await act(async () => {
			toggleBtn?.click();
		});

		expect(calls).toEqual([]);
		expect(toggleBtn?.getAttribute("aria-expanded")).toBe("false");
		expect(toggleBtn?.getAttribute("aria-label")).toBe("No panel on this page");
		expect(toggleBtn?.getAttribute("aria-disabled")).toBe("true");
	});
});
