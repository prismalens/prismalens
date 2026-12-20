// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserSettings, clearedWords } from "./BrowserSettings";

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
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock("@/hooks/use-operator", () => ({
	useOperator: () => ({ managesPairing: h.host }),
}));

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const by = (id: string) =>
	document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

beforeEach(async () => {
	h.host = true;
	for (const f of [h.update, h.clear, h.toast]) f.mockReset();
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

	it("clears only after the confirm, then says what was signed out", async () => {
		h.clear.mockResolvedValue({
			cleared: true,
			browsers: { desktop: false, web: true },
		});
		await render();
		await act(async () => by("browser-clear")?.click());
		expect(h.clear).not.toHaveBeenCalled();
		await act(async () => by("browser-clear-confirm-ok")?.click());
		expect(h.clear).toHaveBeenCalledTimes(1);
		expect(h.toast.mock.calls).toEqual([
			[{ title: "Signed out of every site" }],
		]);
	});

	it("is read-only on a device that is not the host", async () => {
		h.host = false;
		await render();
		expect(by("agent-browser")?.disabled).toBe(true);
		expect(by("browser-clear")?.disabled).toBe(true);
	});

	it("says so when the desktop app's own sign-ins were out of reach", () => {
		expect(clearedWords({ desktop: false, web: true }, true)).toBe(
			"Signed out of the server's browser. The desktop app's sign-ins are still there.",
		);
		expect(clearedWords({ desktop: true, web: true }, true)).toBe(
			"Signed out of every site",
		);
	});
});
