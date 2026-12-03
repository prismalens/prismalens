// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceTabs } from "./PlaceTabs";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/components/shared/Hint", () => ({
	Hint: ({ children }: { children?: React.ReactNode }) => children,
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	navigate.mockClear();
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

const tab = (id: string) =>
	container.querySelector(`[data-testid="place-tab-${id}"]`) as HTMLElement;

describe("the Services page's place tabs", () => {
	it("name Projects and Services, Services the current one", async () => {
		await act(async () => root.render(<PlaceTabs id="services" />));
		expect(
			Array.from(
				container.querySelectorAll('[data-testid^="place-tab-"]'),
				(t) => [t.getAttribute("data-testid"), t.textContent],
			),
		).toEqual([
			["place-tab-projects", "Projects"],
			["place-tab-services", "Services"],
		]);
		expect(tab("services").getAttribute("aria-selected")).toBe("true");
	});

	it("open Settings → Projects from the Projects tab", async () => {
		await act(async () => root.render(<PlaceTabs id="services" />));
		// Radix activates a tab as it takes focus.
		await act(async () => tab("projects").focus());
		expect(navigate).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenCalledWith({
			to: "/settings",
			search: { tab: "projects" },
		});
	});
});
