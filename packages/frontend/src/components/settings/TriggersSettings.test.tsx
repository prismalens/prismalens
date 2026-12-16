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
vi.mock("@/components/schedules/SchedulesSection", () => ({
	NewScheduleAction: () => <button type="button" data-testid="new-schedule" />,
	SchedulesSection: () => <div data-testid="schedules-section" />,
}));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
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
	it("offers a new schedule and links to received alerts under Triggers", () => {
		act(() => root.render(<TriggersSettings />));
		const page = q("automation-page");
		expect(
			Array.from(page?.querySelectorAll("h2") ?? [], (h2) => h2.textContent),
		).toEqual(["Schedules"]);
		expect(page?.contains(q("new-schedule"))).toBe(true);
		expect(page?.contains(q("schedules-section"))).toBe(true);
		expect(q("automation-alerts")?.getAttribute("href")).toBe("/alerts");
		expect(q("automation-alerts")?.textContent).toBe("Received alerts");
	});
});
