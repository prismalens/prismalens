// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** A tab the desktop's window holds: its name, and the token that admits its `<webview>` (#1411). */
export interface GuestSlot {
	tab: string;
	token: string;
}

export interface DesktopBrowser {
	/** The tabs to render, now and on every change; listening says this page can hold them. */
	onGuests: (listener: (guests: GuestSlot[]) => void) => () => void;
	/** Escape twice in a tab: focus comes back to the app. */
	onLeave: (listener: (tab: string) => void) => () => void;
	/** The person pressed in a tab, so open menus close. */
	onPress: (listener: (tab: string) => void) => () => void;
}

/** What the Electron preload exposes (`apps/desktop/src/preload.cts`); absent in a browser. */
interface DesktopBridge {
	keepAwake?: (enabled?: boolean) => Promise<boolean | null>;
	update?: (action: "status" | "check" | "restart") => Promise<{
		phase: "idle" | "checking" | "downloading" | "ready" | "failed" | "current";
		channel: "stable" | "nightly";
		version?: string;
		reason?: string;
	} | null>;
	platform: string;
	setTheme: (theme: "light" | "dark") => void;
	onRoute?: (listener: (path: string) => void) => () => void;
	/** Only a window on the local backend can host a guest. */
	browser?: DesktopBrowser;
	/** A native folder pick (#1020); `unavailable` when the server does not read this disk. */
	pickFolder?: () => Promise<
		{ path: string } | { path: null } | { unavailable: true }
	>;
	/** The terminal key the launcher got when it paired (#931); absent in older builds. */
	terminalKey?: () => string | undefined;
	/** The key this window sends with every request that changes something; absent in older builds. */
	deviceKey?: () => string | undefined;
	/** Main stored a key it claimed after boot; the listener reads `terminalKey` again. */
	onTerminalKey?: (listener: () => void) => () => void;
}

declare global {
	interface Window {
		prismalensDesktop?: DesktopBridge;
	}
}

/**
 * The desktop title row, `--header-h` and TITLEBAR_HEIGHT in apps/desktop (#1020):
 * floating menus keep below the window controls.
 */
export function titleRowHeight(): number {
	return desktopBridge() ? 44 : 0;
}

export function desktopBridge(): DesktopBridge | undefined {
	const bridge =
		typeof window === "undefined" ? undefined : window.prismalensDesktop;
	const browser = bridge?.browser;
	// An older shell can load a newer server UI. Keep its other capabilities
	// and use the host browser when its preload cannot manage a guest (#1520).
	if (
		browser &&
		[browser.onGuests, browser.onLeave, browser.onPress].some(
			(method) => typeof method !== "function",
		)
	) {
		return { ...bridge, browser: undefined };
	}
	return bridge;
}

export const LEAVE_HINT =
	"Your keys go to the page. Press Escape twice to leave.";
