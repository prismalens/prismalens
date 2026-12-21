// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SchedulesSection } from "./SchedulesSection";

const schedules = vi.hoisted(() => ({
	value: { isLoading: true, data: undefined, error: null } as {
		isLoading: boolean;
		data: unknown;
		error: null;
	},
}));
vi.mock("@/lib/api/hooks/use-schedules-orpc", () => ({
	useSchedules: () => schedules.value,
	useSetScheduleEnabled: () => ({ mutate: vi.fn() }),
	useRunScheduleNow: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/thread/HelperThread", () => ({
	HelperThread: () => <div data-testid="helper-thread" />,
}));
vi.mock("@/components/schedules/schedule-templates", () => ({
	ScheduleTemplates: () => <div data-testid="schedule-templates" />,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: () => null,
	useNavigate: () => vi.fn(),
}));
vi.mock("@/components/schedules/ScheduleDialog", () => ({
	ScheduleDialog: () => null,
}));

describe("SchedulesSection layout (review of #1031)", () => {
	it("is its own container, so the @3xl table layout can apply", () => {
		const html = renderToStaticMarkup(<SchedulesSection />);
		const root = /^<div class="([^"]*)"/.exec(html)?.[1] ?? "";
		expect(root.split(" ")).toContain("@container");
		expect(root).not.toContain("max-w-(--reading-w)");
	});
});

describe("an empty Schedules page", () => {
	const empty = (canEdit: boolean) => ({
		isLoading: false,
		error: null,
		data: { canEdit, hostName: "host", schedules: [], builtIns: [] },
	});

	it("offers the host templates and no ask-how box", () => {
		schedules.value = empty(true);
		const html = renderToStaticMarkup(<SchedulesSection />);
		expect(html).toContain('data-testid="schedule-templates"');
		expect(html).not.toContain('data-testid="helper-thread"');
	});

	it("offers the ask-how box to a device that can't save schedules", () => {
		schedules.value = empty(false);
		const html = renderToStaticMarkup(<SchedulesSection />);
		expect(html).toContain('data-testid="helper-thread"');
	});
});

describe("a schedule row's cadence says how often it really runs", () => {
	const row = (recurrence: unknown, description: string) => ({
		id: "s1",
		name: "Check",
		recurrence,
		description,
		enabled: true,
		nextRunAt: null,
		lastTick: null,
		unreadRuns: 0,
	});
	vi.stubGlobal("window", { location: { origin: "http://host" } });
	const listed = (s: ReturnType<typeof row>) => {
		schedules.value = {
			isLoading: false,
			error: null,
			data: { canEdit: true, hostName: "host", schedules: [s], builtIns: [] },
		};
		return renderToStaticMarkup(<SchedulesSection />);
	};
	const every = (everyMinutes: number) => ({
		type: "interval",
		everyMinutes,
		anchorAt: "2026-11-05T00:00:00.000Z",
	});

	it.each([
		[15, "Every 15 min"],
		[90, "Every 90 min"],
		[360, "Every 6 h"],
	])("an interval of %i minutes reads %s", (m, text) => {
		const html = listed(row(every(m), "ignored"));
		expect(html).toContain(text);
		expect(html).not.toContain("Every 1 h");
	});

	it("a custom cron reads the server's description, not Custom", () => {
		const html = listed(
			row(
				{ type: "cron", expr: "*/5 * * * *", timezone: "UTC" },
				"Every 5 minutes",
			),
		);
		expect(html).toContain("Every 5 minutes");
		expect(html).not.toContain(">Custom<");
	});
});
