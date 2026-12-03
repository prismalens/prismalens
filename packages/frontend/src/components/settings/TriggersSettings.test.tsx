// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TriggersSettings } from "./TriggersSettings";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
	last: undefined as { at: string; accepted: number } | undefined,
	pending: false,
	error: false,
	refetch: undefined as unknown as () => void,
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, to, ...props }: { children?: ReactNode; to: string }) => (
		<a href={to} {...props}>
			{children}
		</a>
	),
}));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/lib/api/hooks/use-webhooks-orpc", () => ({
	useLastDelivery: () => ({
		data: h.last,
		isPending: h.pending,
		isError: h.error,
		refetch: h.refetch,
	}),
}));
vi.mock("@/components/schedules/SchedulesSection", () => ({
	NewScheduleAction: () => <button type="button" data-testid="new-schedule" />,
	SchedulesSection: () => <div data-testid="schedules-section" />,
}));
vi.mock("@/components/alerts/AlertsBlank", () => ({
	AlertsBlank: () => <div data-testid="webhook-address" />,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
	h.last = undefined;
	h.pending = false;
	h.error = false;
	h.refetch = vi.fn();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});
afterEach(() => {
	act(() => root.unmount());
	host.remove();
});

const q = (id: string) => host.querySelector(`[data-testid="${id}"]`);

describe("Settings → Triggers", () => {
	it("holds the schedules and the webhook address under the automation page, and links to the received alerts", () => {
		act(() => root.render(<TriggersSettings />));
		const page = q("automation-page");
		expect(
			Array.from(page?.querySelectorAll("h2") ?? [], (h2) => h2.textContent),
		).toEqual(["Schedules", "Alerts and webhooks"]);
		expect(page?.contains(q("new-schedule"))).toBe(true);
		expect(page?.contains(q("schedules-section"))).toBe(true);
		expect(page?.contains(q("webhook-address"))).toBe(true);
		expect(q("automation-alerts")?.getAttribute("href")).toBe("/alerts");
		expect(q("automation-alerts")?.textContent).toBe("Received alerts");
	});

	it("says nothing was received before the first delivery", () => {
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-nothing-yet")?.textContent).toBe("Nothing received yet");
		expect(q("auto-receiving")).toBeNull();
	});

	it("names the last delivery's time and how many alerts it accepted", () => {
		// Local noon and local 09:30 the same day: the shown time does not move with the zone.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(2020, 2, 4, 12, 0));
		h.last = { at: new Date(2020, 2, 4, 9, 30).toISOString(), accepted: 3 };
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-nothing-yet")).toBeNull();
		expect(q("auto-receiving")?.textContent).toBe(
			"Last delivery 09:303 accepted",
		);
		vi.useRealTimers();
	});

	it("says it couldn't read deliveries when the read failed, never that nothing was received, and Retry reads again", () => {
		h.error = true;
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-nothing-yet")).toBeNull();
		expect(q("auto-receiving")).toBeNull();
		const problem = q("state-problem");
		expect(problem?.textContent).toBe("Couldn't read deliveries.Retry");
		act(() => problem?.querySelector("button")?.click());
		expect(h.refetch).toHaveBeenCalledTimes(1);
	});

	it("shows Loading, never a guess, while the read is pending", () => {
		h.pending = true;
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-nothing-yet")).toBeNull();
		expect(q("auto-receiving")).toBeNull();
		expect(q("state-problem")).toBeNull();
		expect(q("state-loading")).not.toBeNull();
		expect(q("automation-page")?.contains(q("state-loading"))).toBe(true);
	});

	it("shows no Loading once the read has settled, with or without a delivery", () => {
		act(() => root.render(<TriggersSettings />));
		expect(q("state-loading")).toBeNull();
		h.last = { at: new Date().toISOString(), accepted: 1 };
		act(() => root.render(<TriggersSettings />));
		expect(q("state-loading")).toBeNull();
	});

	it("keeps the last delivery it has when a refresh fails", () => {
		h.error = true;
		h.last = { at: new Date().toISOString(), accepted: 1 };
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-receiving")).not.toBeNull();
		expect(q("state-problem")).toBeNull();
	});
});
