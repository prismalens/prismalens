// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_PAGES } from "./settings-pages";

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/components/projects/ProjectList", () => ({
	ProjectList: ({ add }: { add?: boolean }) => (
		<div data-testid="projects-page" data-add={String(add)} />
	),
}));
vi.mock("./TriggersSettings", () => ({
	TriggersSettings: () => <div data-testid="automation-page" />,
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

describe("the Projects and Triggers settings pages", () => {
	it("draws the project list on the projects page and hands it add", async () => {
		const Page = SETTINGS_PAGES.projects;
		await act(async () => {
			await Page.preload(true);
			root.render(<Page add />);
		});
		expect(
			host
				.querySelector('[data-testid="projects-page"]')
				?.getAttribute("data-add"),
		).toBe("true");
		await act(async () => root.render(<Page />));
		expect(
			host
				.querySelector('[data-testid="projects-page"]')
				?.getAttribute("data-add"),
		).toBe("undefined");
	});

	it("draws the automation page on the triggers page", async () => {
		const Page = SETTINGS_PAGES.triggers;
		await act(async () => {
			await Page.preload(true);
			root.render(<Page />);
		});
		expect(
			host.querySelector('[data-testid="automation-page"]'),
		).not.toBeNull();
	});
});
