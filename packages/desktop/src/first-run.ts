// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * First run's small window (#1239 (e)): the app's /welcome screen alone, before the main window.
 * Leaving /welcome hands its destination to the main window; closing it is Skip.
 */
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

export const WELCOME_PATH = "/welcome";
export const WELCOME_SIZE = { width: 560, height: 640 } as const;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The main window's path once the small window navigates off /welcome; null while it stays. */
export function leftWelcome(url: string, base: string): string | null {
	let at: URL;
	try {
		at = new URL(url);
	} catch {
		return null;
	}
	if (at.origin !== new URL(base).origin) return null;
	if (at.pathname === WELCOME_PATH || at.pathname.startsWith("/pair"))
		return null;
	return `${at.pathname}${at.search}`;
}

/** The host-only routes check the page's origin; a native request names it itself. */
const post = (fetch: Fetch, url: string, body: unknown) =>
	fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: new URL(url).origin,
		},
		body: JSON.stringify(body),
		credentials: "include",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
const TIMEOUT_MS = 5_000;

/** Whether this workspace still owes its first run; any failure opens the app instead. */
export async function firstRunPending(
	fetch: Fetch,
	base: string,
): Promise<boolean> {
	try {
		const res = await post(fetch, `${base}/api/projects/import/available`, {});
		if (!res.ok) return false;
		const got = (await res.json()) as {
			available?: unknown;
			dismissed?: unknown;
		};
		return got.available === true && got.dismissed === false;
	} catch {
		return false;
	}
}

/** Closing the small window counts as Skip, so it never opens again; false when not saved. */
export async function skipFirstRun(
	fetch: Fetch,
	base: string,
): Promise<boolean> {
	try {
		const res = await post(fetch, `${base}/api/projects/import/dismiss`, {
			dismissed: true,
		});
		return res.ok;
	} catch {
		return false;
	}
}

export interface WelcomeWindowDeps {
	base: string;
	/** The app's own window options: icon, frame and preload. */
	chrome: BrowserWindowConstructorOptions;
	create: (options: BrowserWindowConstructorOptions) => BrowserWindow;
	fetch: Fetch;
	/** A path asked for while the window shows (the tray's Settings). */
	queued: () => string | null;
	onShow: () => void;
	/** Keeps the window on the app's origin. */
	guard: (win: BrowserWindow) => void;
	/** First run is over: the main window opens on this path. Called once. */
	end: (path: string) => void;
}

/** Opens the small window on /welcome; leaving it, closing it or a failed load ends first run. */
export function openWelcomeWindow(d: WelcomeWindowDeps): BrowserWindow {
	const win = d.create({
		...WELCOME_SIZE,
		resizable: false,
		maximizable: false,
		fullscreenable: false,
		center: true,
		title: "Welcome to PrismaLens",
		show: false,
		...d.chrome,
	});
	win.once("ready-to-show", () => {
		win.show();
		d.onShow();
	});
	let handed = false;
	const finish = (path: string) => {
		if (handed) return;
		handed = true;
		d.end(path);
		if (!win.isDestroyed()) win.close();
	};
	const handOff = (url: string) => {
		const next = leftWelcome(url, d.base);
		if (next !== null) finish(next);
	};
	win.webContents.on("did-navigate", (_e, url) => handOff(url));
	win.webContents.on("did-navigate-in-page", (_e, url) => handOff(url));
	// A welcome that cannot draw gives way to the main window, whose own gate shows the screen.
	win.webContents.on("did-fail-load", (_e, _code, _desc, _url, isMainFrame) => {
		if (isMainFrame) finish("/");
	});
	win.webContents.once("render-process-gone", () => finish("/"));
	win.on("closed", () => {
		if (handed) return;
		handed = true;
		// Closing is Skip; when the save fails the page records the skip on its way in.
		void skipFirstRun(d.fetch, d.base).then((saved) => {
			const queued = d.queued();
			const tail = queued ? `&next=${encodeURIComponent(queued)}` : "";
			d.end(saved ? "/" : `${WELCOME_PATH}?skip=true${tail}`);
		});
	});
	win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	d.guard(win);
	win.loadURL(`${d.base}${WELCOME_PATH}`);
	return win;
}
