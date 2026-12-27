// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendFeedbackTo } from "@/lib/feedback";
import { BrowserSettings } from "./BrowserSettings";

const h = vi.hoisted(() => ({
	update: vi.fn(),
	clear: vi.fn(),
	toast: vi.fn(),
	host: true,
}));
vi.mock("@/lib/api/hooks/use-browser-orpc", () => ({
	useBrowserSettings: () => ({
		data: { agentBrowser: true, links: "system" },
		status: "success",
		fetchStatus: "idle",
		refetch: vi.fn(),
		errorUpdateCount: 0,
	}),
	useUpdateBrowserSettings: () => ({ mutate: h.update, isPending: false }),
	useClearBrowser: () => ({ mutateAsync: h.clear }),
}));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: h.host }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ABOUT_LINKS = "Pages this computer serves always open beside the thread.";
const ABOUT_CLEAR = "Signs out of every site and closes every tab.";

let container: HTMLDivElement;
let root: Root;
const by = (id: string) =>
	document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

beforeEach(async () => {
	h.host = true;
	for (const f of [h.update, h.clear, h.toast]) f.mockReset();
	sendFeedbackTo(h.toast.mockReturnValue({ dismiss: () => {} }));
	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});
afterEach(async () => {
	await act(async () => root.unmount());
	container.remove();
	delete window.prismalensDesktop;
});
const render = () => act(async () => root.render(<BrowserSettings />));

describe("Settings, Browser", () => {
	it("shows Agents can use the browser switched on, and turning it off saves only that", async () => {
		await render();
		const row = by("agent-browser-row");
		expect(row?.textContent).toContain("Agents can use the browser");
		expect(
			row
				?.querySelector('[data-testid="setting-about"]')
				?.getAttribute("aria-description"),
		).toBe("Its own profile; take control any time");
		expect(by("agent-browser")?.getAttribute("aria-checked")).toBe("true");
		await act(async () => by("agent-browser")?.click());
		expect(h.update.mock.calls).toEqual([[{ agentBrowser: false }]]);
	});

	it("offers where links open only in the desktop app", async () => {
		await render();
		expect(by("browser-links-row")).toBeNull();
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		await render();
		expect(by("browser-links")?.textContent).toBe("Your browser");
	});

	const pressClear = async () => {
		await act(async () => by("browser-clear")?.click());
		await act(async () => by("browser-clear-confirm-ok")?.click());
	};
	const answer = (desktop: boolean) =>
		h.clear.mockResolvedValueOnce({
			cleared: true,
			browsers: { desktop, web: true },
		});

	it.each([
		{ desktop: false, title: "Signed out of the server's browser" },
		{ desktop: true, title: "Signed out of every site" },
	])(
		"clears only after the confirm, then closes it and says $title",
		async ({ desktop, title }) => {
			answer(desktop);
			await render();
			await act(async () => by("browser-clear")?.click());
			expect(h.clear).not.toHaveBeenCalled();
			await act(async () => by("browser-clear-confirm-ok")?.click());
			expect(h.clear).toHaveBeenCalledTimes(1);
			expect(h.toast.mock.calls.map(([t]) => t.title)).toEqual([title]);
			expect(by("browser-clear-confirm")).toBeNull();
		},
	);

	it("keeps the confirm open in the desktop app when only the server's browser was signed out, and Clear tries again", async () => {
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		answer(false);
		answer(true);
		await render();
		await pressClear();
		expect(h.clear).toHaveBeenCalledTimes(1);
		expect(h.toast.mock.calls).toEqual([]);
		expect(
			by("browser-clear-confirm")?.querySelector('[role="alert"]')?.textContent,
		).toBe(
			"Only the server's browser was signed out. The desktop app's sign-ins are still there.",
		);
		await act(async () => by("browser-clear-confirm-ok")?.click());
		expect(h.clear).toHaveBeenCalledTimes(2);
		expect(h.toast.mock.calls.map(([t]) => t.title)).toEqual([
			"Signed out of every site",
		]);
		expect(by("browser-clear-confirm")).toBeNull();
	});

	it("is read-only on a device that is not the host, and each row says so beside its own explanation", async () => {
		h.host = false;
		window.prismalensDesktop = { platform: "win32", setTheme: () => {} };
		await render();
		expect(by("agent-browser")?.disabled).toBe(true);
		expect(by("browser-clear")?.disabled).toBe(true);
		expect(by("browser-links")?.disabled).toBe(true);
		const rows = [
			...document.querySelectorAll('[data-testid="host-only"]'),
		].map((why) => {
			const row = why.closest('[data-testid$="-row"]');
			return {
				why: why.textContent,
				about: row
					?.querySelector('[data-testid="setting-about"]')
					?.getAttribute("aria-description"),
			};
		});
		const why = "Only the computer running PrismaLens can change this.";
		expect(rows).toEqual([
			{ why, about: "Its own profile; take control any time" },
			{ why, about: ABOUT_LINKS },
			{ why, about: ABOUT_CLEAR },
		]);
	});
});
