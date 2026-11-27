// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyText } from "@/components/kit/menu-entries";
import { bindingOf } from "@/lib/shortcuts";
import { appTerminal } from "./app.actions";
import { HeaderControls } from "./HeaderControls";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const hints = vi.hoisted(() => [] as Array<{ label: string; keys?: string[] }>);
vi.mock("@/components/shared/Hint", () => ({
	Hint: (p: { label: string; keys?: string[]; children: ReactNode }) => {
		hints.push({ label: p.label, keys: p.keys });
		return p.children;
	},
}));
const prefs = vi.hoisted(() => ({
	bottomPanel: false,
	setBottomPanel: vi.fn(),
}));
vi.mock("@/hooks/use-layout-prefs", () => ({ useLayoutPrefs: () => prefs }));
const media = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/use-media-query", () => ({
	PHONE: "(max-width: 767px)",
	useMediaQuery: () => media.phone,
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
	hints.length = 0;
	prefs.bottomPanel = false;
	prefs.setBottomPanel.mockClear();
	media.phone = false;
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
});

describe("HeaderControls (audit §4: the same controls on every page)", () => {
	it("names Terminal with its registered action's label and key, and opens the bottom panel", async () => {
		await act(async () => root.render(<HeaderControls />));
		const button = container.querySelector(
			'[data-testid="header-terminal"]',
		) as HTMLButtonElement;
		expect(button.getAttribute("aria-label")).toBe(appTerminal.label);
		expect(button.getAttribute("aria-expanded")).toBe("false");
		expect(button.getAttribute("aria-controls")).toBe("panel-bottom");
		expect(hints).toEqual([
			{
				label: appTerminal.label,
				keys: keyText(bindingOf("app.terminal")).split("+"),
			},
		]);
		await act(async () => button.click());
		expect(prefs.setBottomPanel).toHaveBeenCalledWith(true);
	});

	it("puts the page's panel toggle last, after Terminal", async () => {
		await act(async () =>
			root.render(
				<HeaderControls
					panel={<button type="button" data-testid="panel-toggle" />}
				/>,
			),
		);
		const ids = Array.from(
			container.querySelectorAll('[data-testid="header-controls"] button'),
		).map((b) => b.getAttribute("data-testid"));
		expect(ids).toEqual(["header-terminal", "panel-toggle"]);
	});

	it("on a phone, which has no bottom panel, draws only the page's panel toggle", async () => {
		media.phone = true;
		await act(async () => root.render(<HeaderControls />));
		expect(container.innerHTML).toBe("");
		await act(async () =>
			root.render(
				<HeaderControls
					panel={<button type="button" data-testid="panel-toggle" />}
				/>,
			),
		);
		expect(container.innerHTML).toBe(
			'<button type="button" data-testid="panel-toggle"></button>',
		);
	});
});
