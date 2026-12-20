// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { WebPreferences } from "electron";

export const BROWSER_CHANNEL = {
	/** The page is up and can hold guests; main answers with the ones it has. */
	mounted: "prismalens:browser:mounted",
	guests: "prismalens:browser:guests",
	press: "prismalens:browser:press",
	leave: "prismalens:browser:leave",
} as const;

/** One tab the app page shows as a `<webview>`, admitted by its token. */
export interface GuestSlot {
	tab: string;
	token: string;
}

export function guestPreferences(
	params: Record<string, unknown>,
	token: string | null,
	connected: boolean,
	session: Electron.Session,
	packaged: boolean,
): WebPreferences | null {
	if (
		connected ||
		!token ||
		params.src !== `about:blank#${token}` ||
		params.partition ||
		params.preload ||
		params.nodeintegration ||
		params.webpreferences ||
		params.nodeintegrationinsubframes ||
		params.disablewebsecurity ||
		params.allowpopups
	)
		return null;
	return {
		session,
		sandbox: true,
		contextIsolation: true,
		nodeIntegration: false,
		nodeIntegrationInSubFrames: false,
		nodeIntegrationInWorker: false,
		webviewTag: false,
		webSecurity: true,
		allowRunningInsecureContent: false,
		devTools: !packaged,
		spellcheck: false,
		// A page cannot raise alert, confirm or prompt in the app's name (#977 OBJ-010).
		disableDialogs: true,
	};
}

/**
 * A navigation's target as it is, or null: what the guards check. Strict: no
 * scheme is added, so `tel:123` is never read as a host (#977 OBJ-017).
 */
export function webUrl(raw: string): URL | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (url.username || url.password || !url.hostname) return null;
	return url;
}

/** What the user typed, as a URL to load, or null: http(s) only, a bare host read as https. */
export function browserUrl(raw: string): URL | null {
	const text = raw.trim();
	if (!text) return null;
	// `localhost:3000` is a host and port, not a scheme; a typed loopback address is http, as in T3 Code (#977 OBJ-014).
	const scheme =
		/^[a-z][a-z0-9+.-]*:/i.test(text) &&
		!/^[a-z0-9.-]+:\d{1,5}(\/|$)/i.test(text);
	const loopback =
		/^(localhost|127(\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(
			text,
		);
	const withScheme = scheme ? text : `${loopback ? "http" : "https"}://${text}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (url.username || url.password || !url.hostname) return null;
	return url;
}

export function isAppOrigin(url: string, base: string): boolean {
	try {
		return new URL(url).origin === new URL(base).origin;
	} catch {
		return false;
	}
}

/**
 * Only the app's own top frame in the app window may drive the browser:
 * a page that navigated the window elsewhere, or a frame inside it, may not.
 */
export function trustedSender(
	event: {
		sender: unknown;
		senderFrame?: { url: string; parent: unknown } | null;
	},
	appContents: unknown,
	base: string,
): boolean {
	const frame = event.senderFrame;
	return (
		event.sender === appContents &&
		!!frame &&
		frame.parent === null &&
		isAppOrigin(frame.url, base)
	);
}
