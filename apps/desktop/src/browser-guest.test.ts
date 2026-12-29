// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Closing the window around tabs in use (#1411). `main-connect.test.ts` boots main with no
 * backend of its own, so it never serves a tab; this drives the module main calls.
 */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { DESKTOP_BROWSER } from "prismalens/host/config";
import type { BrowserWindow } from "electron";
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ mounted: [] as Array<(event: unknown) => void> }));

vi.mock("electron", () => ({
	ipcMain: {
		on: (_channel: string, listener: (event: unknown) => void) =>
			h.mounted.push(listener),
		off: () => {},
	},
}));
vi.mock("./browser-session.js", () => ({
	browserSession: () => ({ session: {}, temporary: null }),
}));

const APP = "http://127.0.0.1:4321";

/** A window holding `tabs`, served to a backend as main serves it. */
async function windowWith(...tabs: string[]) {
	const { attachBrowser, hideWhileInUse, serveBrowser } = await import(
		"./browser-guest.js"
	);
	const host = Object.assign(new EventEmitter(), {
		send: () => {},
		isDestroyed: () => false,
		setBackgroundThrottling: () => {},
		getURL: () => `${APP}/`,
	});
	const window = Object.assign(new EventEmitter(), {
		webContents: host,
		hide: vi.fn(),
		destroy: vi.fn(),
	});
	const quit = { quitting: false };
	const asWindow = window as unknown as BrowserWindow;
	attachBrowser(asWindow, () => APP, false);
	hideWhileInUse(asWindow, () => quit.quitting);
	for (const listener of h.mounted)
		listener({ sender: host, senderFrame: { url: `${APP}/`, parent: null } });
	const backend = Object.assign(new EventEmitter(), {
		connected: true,
		send: () => true,
	});
	serveBrowser(backend as unknown as ChildProcess);
	const command = (message: Record<string, unknown>) =>
		backend.emit("message", { kind: DESKTOP_BROWSER, ...message });
	for (const tab of tabs) command({ type: "open", tab, owner: "agent" });
	const use = (tab: string, inUse: boolean) =>
		command({ type: "in-use", tab, inUse });
	/** True when the close was held, so Electron does not destroy the window. */
	const close = () => {
		const event = { preventDefault: vi.fn() };
		window.emit("close", event);
		return event.preventDefault.mock.calls.length === 1;
	};
	return { window, quit, use, close, command };
}

beforeEach(() => {
	h.mounted.length = 0;
	vi.resetModules();
});

it("hides the window instead of closing it while a tab is in use", async () => {
	const { window, use, close } = await windowWith("a");
	use("a", true);
	expect(close()).toBe(true);
	expect(window.hide).toHaveBeenCalledTimes(1);
	expect(window.destroy).not.toHaveBeenCalled();
});

it("lets the window be destroyed when no tab is in use", async () => {
	const { window, use, close } = await windowWith("a");
	expect(close()).toBe(false);
	use("a", true);
	use("a", false);
	expect(close()).toBe(false);
	expect(window.hide).not.toHaveBeenCalled();
});

it("destroys the hidden window when the last use ends, not before", async () => {
	const { window, use, close } = await windowWith("a", "b");
	use("a", true);
	use("b", true);
	close();
	use("a", false);
	expect(window.destroy).not.toHaveBeenCalled();
	use("b", false);
	expect(window.destroy).toHaveBeenCalledTimes(1);
});

it("destroys the hidden window when the tab in use is closed", async () => {
	const { window, use, close, command } = await windowWith("a");
	use("a", true);
	close();
	command({ type: "close", tab: "a" });
	expect(window.destroy).toHaveBeenCalledTimes(1);
});

it("keeps a window that was shown again, or never hidden, when the last use ends", async () => {
	const { window, use, close } = await windowWith("a");
	use("a", true);
	use("a", false);
	use("a", true);
	close();
	window.emit("show");
	use("a", false);
	expect(window.destroy).not.toHaveBeenCalled();
});

it("never holds a close once the app is quitting, even with a tab in use", async () => {
	const { window, quit, use, close } = await windowWith("a");
	use("a", true);
	quit.quitting = true;
	expect(close()).toBe(false);
	expect(window.hide).not.toHaveBeenCalled();
});
