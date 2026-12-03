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
	useLastDelivery: () => ({ data: h.last }),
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

	it("names the last delivery and how many alerts it accepted", () => {
		h.last = { at: "2020-03-04T09:30:00.000Z", accepted: 3 };
		act(() => root.render(<TriggersSettings />));
		expect(q("auto-nothing-yet")).toBeNull();
		expect(q("auto-receiving")?.textContent).toMatch(
			/^Last delivery .*3 accepted$/,
		);
	});
});
