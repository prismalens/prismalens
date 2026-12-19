// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Route } from "./$id";

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: { component: React.ComponentType }) => ({
		options,
		useParams: () => ({ id: "schedule-1" }),
	}),
	useNavigate: () => vi.fn(),
	Link: ({
		children,
		to,
		params,
		search,
	}: {
		children: React.ReactNode;
		to: string;
		params?: { id: string };
		search?: { thread?: string };
	}) => (
		<a
			href={`${to.replace("$id", params?.id ?? "")}${search?.thread ? `?thread=${search.thread}` : ""}`}
		>
			{children}
		</a>
	),
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedule: () => ({
		data: {
			schedule: {
				id: "schedule-1",
				name: "Check",
				enabled: true,
				subject: "none",
				description: "Daily",
				recurrence: { type: "interval" },
				missedPolicy: "skip",
			},
			canEdit: false,
			hostName: "host",
			ticks: [
				{
					id: "tick-1",
					outcome: "started",
					scheduledFor: "2026-10-28T09:00:00Z",
					run: { id: "run-1", incidentId: "incident-1", status: "failed" },
				},
				{
					id: "tick-2",
					outcome: "started",
					scheduledFor: "2026-10-28T08:00:00Z",
					run: { id: "run-2", incidentId: null, status: "running" },
				},
			],
		},
	}),
	useDeleteSchedule: () => ({}),
	useRunScheduleNow: () => ({}),
	useSetScheduleEnabled: () => ({}),
}));
vi.mock("@/lib/api/hooks/use-threads-orpc", () => ({
	useThreadStatuses: () => ({}),
	useThreadAskState: () => ({
		statusFor: (_id: string, status: unknown) => status,
	}),
}));
vi.mock("@/components/schedules/use-older-ticks", () => ({
	useOlderTicks: () => ({ ticks: [], done: true }),
}));
vi.mock("@/hooks/use-page-title", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/kit/Surface", () => ({
	Surface: ({ children }: { children: React.ReactNode }) => children,
	SurfaceMore: () => null,
}));
vi.mock("@/components/shell/LayoutToggles", () => ({
	LayoutToggles: () => null,
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("links scheduled runs to their incident conversation or their thread", async () => {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	const Page = Route.options.component;
	if (!Page) throw new Error("Schedule page component is missing");
	await act(async () => root.render(<Page />));
	const rows = container.querySelectorAll('[data-testid="schedule-tick"]');
	expect(
		Array.from(rows, (row) => row.querySelector("a")?.getAttribute("href")),
	).toEqual([
		"/incidents/incident-1/conversation?thread=run-1",
		"/threads/run-2",
	]);
	await act(async () => root.unmount());
	container.remove();
});
