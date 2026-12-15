// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomUUID } from "node:crypto";
import {
	type BrowserWindow,
	type Event,
	ipcMain,
	shell,
	type WebContents,
} from "electron";
import {
	BROWSER_CHANNEL,
	browserState,
	browserUrl,
	guestPreferences,
	isAppOrigin,
	isGo,
	trustedSender,
	webUrl,
} from "./browser.js";
import { browserSession } from "./browser-session.js";

export function attachBrowser(
	window: BrowserWindow,
	app: () => string,
	packaged: boolean,
): () => void {
	const host = window.webContents;
	const { session: profile, temporary } = browserSession();
	let page: WebContents | undefined;
	let token: string | null = null;
	let pending: string | null = null;
	let attaching = false;
	let owner: string | undefined;
	let refused: string | null = null;
	let popup: string | null = null;
	let login = false;
	const send = () => {
		if (host.isDestroyed()) return;
		host.send(
			BROWSER_CHANNEL.state,
			browserState(page, {
				refused,
				popup,
				login,
				temporary,
				focused: page?.isFocused() ?? false,
			}),
		);
	};
	const clear = () => {
		const old = page;
		page = undefined;
		token = pending = refused = popup = null;
		attaching = login = false;
		if (old && !old.isDestroyed()) old.close();
		if (!host.isDestroyed()) host.send(BROWSER_CHANNEL.guest, null);
		send();
	};
	const navigate = () => {
		if (!page || !pending) return;
		const target = pending;
		pending = null;
		void page.loadURL(target).catch(send);
	};
	host.on("will-attach-webview", (event, prefs, params) => {
		const safe = guestPreferences(
			params,
			token,
			!isAppOrigin(host.getURL(), app()),
			profile,
			packaged,
		);
		if (!safe) return event.preventDefault();
		token = null;
		attaching = true;
		for (const key of Object.keys(prefs)) Reflect.deleteProperty(prefs, key);
		Object.assign(prefs, safe);
		params.src = "about:blank";
		delete params.useragent;
		delete params.httpreferrer;
	});
	// A refused main-frame navigation is said once; a subframe's is dropped quietly (#977 OBJ-007).
	const guard = (event: Event, url: string, mainFrame = true) => {
		if (webUrl(url)) return;
		event.preventDefault();
		if (!mainFrame) return;
		refused = url;
		send();
	};

	host.on("did-attach-webview", (_, wc) => {
		if (!attaching || wc.session !== profile) return wc.close();
		attaching = false;
		page = wc;
		wc.once("destroyed", () => {
			if (page === wc) clear();
		});
		let lastEscape = -Infinity;
		wc.on("before-input-event", (event, input) => {
			if (input.type !== "keyDown" || input.isAutoRepeat) return;
			const now = performance.now();
			if (input.key === "Escape" && now - lastEscape <= 500) {
				event.preventDefault();
				host.focus();
				host.send(BROWSER_CHANNEL.leave);
				lastEscape = -Infinity;
			} else lastEscape = input.key === "Escape" ? now : -Infinity;
		});
		wc.on("before-mouse-event", (event, mouse) => {
			if (mouse.type === "mouseDown") host.send(BROWSER_CHANNEL.press);
			// Electron's blink_converter.cc reports side buttons omitted by MouseInputEvent (#1411).
			const button: string | undefined = mouse.button;
			if (button !== "back" && button !== "forward") return;
			event.preventDefault();
			if (mouse.type === "mouseDown") {
				if (button === "back") wc.navigationHistory.goBack();
				else wc.navigationHistory.goForward();
			}
		});
		// A page never opens a window, here or in the user's own browser: the popup is named
		// and the user decides (#977 OBJ-009, OBJ-019).
		wc.setWindowOpenHandler(({ url }) => {
			popup = webUrl(url) ? url : null;
			send();
			return { action: "deny" };
		});
		wc.on("will-navigate", (event, url) => guard(event, url));
		wc.on("will-redirect", (event, url, _inPlace, isMainFrame) =>
			guard(event, url, isMainFrame),
		);
		wc.on("will-frame-navigate", (event) =>
			guard(event, event.url, event.isMainFrame),
		);
		wc.on("will-attach-webview", (event) => event.preventDefault());
		// No identity leaves with a page: no client certificate, no saved login (#977 OBJ-008).
		wc.on("select-client-certificate", (event, _url, _list, callback) => {
			event.preventDefault();
			// No argument declines; Electron's typing omits it (electronjs.org app docs).
			(callback as (certificate?: Electron.Certificate) => void)();
		});
		wc.on("login", (event, _details, _auth, callback) => {
			event.preventDefault();
			callback();
			login = true;
			send();
		});
		wc.on("did-start-navigation", (details) => {
			if (!details.isMainFrame || details.isSameDocument) return;
			popup = null;
			login = false;
		});
		wc.on("did-navigate", () => {
			refused = null;
		});
		for (const e of [
			"focus",
			"blur",
			"did-start-loading",
			"did-stop-loading",
			"did-navigate",
			"did-navigate-in-page",
			"page-title-updated",
		] as const)
			wc.on(e as "did-stop-loading", send);

		wc.once("dom-ready", navigate);
	});
	const trusted = (event: Electron.IpcMainEvent) =>
		trustedSender(event, host, app());
	const onOwner = (event: Electron.IpcMainEvent, id: unknown) => {
		if (!trusted(event) || typeof id !== "string" || owner === id) return;
		if (owner !== undefined) clear();
		owner = id;
	};
	const onOpen = (event: Electron.IpcMainEvent, raw: unknown) => {
		if (!trusted(event) || typeof raw !== "string") return;
		const url = browserUrl(raw);
		refused = url ? null : raw;
		if (!url) return send();
		pending = url.href;
		if (page) return navigate();
		if (!token && !attaching) {
			token = randomUUID();
			host.send(BROWSER_CHANNEL.guest, token);
		}
	};
	const onGo = (event: Electron.IpcMainEvent, go: unknown) => {
		if (!trusted(event) || !isGo(go)) return;
		if (go === "clear") return clear();
		if (go === "state") return send();
		if (!page) return;
		if (go === "back") page.navigationHistory.goBack();
		else if (go === "forward") page.navigationHistory.goForward();
		else if (go === "reload") page.reload();
		else if (webUrl(page.getURL())) void shell.openExternal(page.getURL());
	};
	ipcMain.on(BROWSER_CHANNEL.owner, onOwner);
	ipcMain.on(BROWSER_CHANNEL.open, onOpen);
	ipcMain.on(BROWSER_CHANNEL.go, onGo);
	const detach = () => {
		ipcMain.off(BROWSER_CHANNEL.owner, onOwner);
		ipcMain.off(BROWSER_CHANNEL.open, onOpen);
		ipcMain.off(BROWSER_CHANNEL.go, onGo);
		clear();
	};
	window.once("closed", detach);
	host.on("did-start-navigation", (details) => {
		if (details.isMainFrame && !details.isSameDocument) clear();
	});
	return detach;
}
