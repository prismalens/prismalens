// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type {
	BrowserOwner,
	DesktopBrowserCommand,
	DesktopBrowserEvent,
} from "@prismalens/wire/config/desktop-browser";
import {
	type BrowserWindow,
	type Event,
	ipcMain,
	type WebContents,
} from "electron";
import { DESKTOP_BROWSER } from "prismalens/host/config";
import {
	BROWSER_CHANNEL,
	browserUrl,
	guestPreferences,
	isAppOrigin,
	trustedSender,
	webUrl,
} from "./browser.js";
import { browserSession } from "./browser-session.js";
import { CdpRelay } from "./cdp-relay.js";
import { hostFocus } from "./host-focus.js";

interface Guest {
	tab: string;
	token: string;
	owner: BrowserOwner;
	inUse: boolean;
	page?: WebContents;
	relay?: CdpRelay;
	refused: string | null;
	login: boolean;
}

/** The window that holds guests, while the app page is mounted in it. */
interface Holder {
	send(channel: string, value: unknown): void;
	throttle(on: boolean): void;
	idle(): void;
}

/** Every tab the window holds, by the backend's tab id (#1411). */
const guests = new Map<string, Guest>();
let holder: Holder | null = null;
/** The window closed while an agent used a tab, kept until that ends. */
let hidden: BrowserWindow | null = null;
let channel: ((event: DesktopBrowserEvent) => void) | null = null;

const emit = (event: DesktopBrowserEvent) => channel?.(event);
const anyInUse = () => [...guests.values()].some((g) => g.inUse);

/** One unattached guest at a time, so an attach can only be the one its token names. */
function announce(): void {
	const waiting = [...guests.values()].find((g) => !g.page);
	holder?.send(
		BROWSER_CHANNEL.guests,
		[...guests.values()]
			.filter((g) => g.page || g === waiting)
			.map(({ tab, token }) => ({ tab, token })),
	);
}

function report(g: Guest): void {
	if (!g.relay || !g.page || g.page.isDestroyed()) return;
	emit({
		type: "page",
		tab: g.tab,
		url: g.page.getURL(),
		title: g.page.getTitle(),
		loading: g.page.isLoading(),
		guest: {
			temporary: browserSession().temporary,
			refused: g.refused,
			login: g.login,
		},
	});
}

/** Forgets the tab and ends its page, even one that asks to stay (#977 OBJ-021). */
function drop(g: Guest): void {
	if (guests.get(g.tab) !== g) return;
	guests.delete(g.tab);
	g.relay?.dispose();
	if (g.page && !g.page.isDestroyed()) g.page.close();
	announce();
	emit({ type: "detached", tab: g.tab });
	use();
}

function use(): void {
	holder?.throttle(!anyInUse());
	if (!anyInUse()) holder?.idle();
}

function navigate(g: Guest, to: string): void {
	const page = g.page;
	if (!page) return;
	const history = page.navigationHistory;
	if (to === "back") history.goBack();
	else if (to === "forward") history.goForward();
	else if (to === "reload") page.reload();
	else {
		const url = browserUrl(to);
		g.refused = url ? null : to;
		if (url) void page.loadURL(url.href).catch(() => {});
		report(g);
	}
}

/** Signs every site out; the profile folder stays, since Chromium holds it open. */
async function clear(id: number): Promise<void> {
	for (const g of [...guests.values()]) drop(g);
	const profile = browserSession().session;
	try {
		await profile.clearStorageData();
		await profile.clearCache();
		await profile.clearAuthCache();
		emit({ type: "cleared", id, ok: true });
	} catch {
		emit({ type: "cleared", id, ok: false });
	}
}

function command(c: DesktopBrowserCommand): void {
	if (c.type === "hello") emit({ type: "ready", window: !!holder });
	else if (c.type === "clear") void clear(c.id);
	else if (c.type === "open") open(c);
	else {
		const g = guests.get(c.tab);
		if (g) tabCommand(g, c);
	}
}

function open(c: Extract<DesktopBrowserCommand, { type: "open" }>): void {
	if (holder) {
		guests.set(c.tab, {
			tab: c.tab,
			token: randomUUID(),
			owner: c.owner,
			inUse: false,
			refused: null,
			login: false,
		});
		announce();
	} else emit({ type: "detached", tab: c.tab });
}

function tabCommand(
	g: Guest,
	c: Exclude<DesktopBrowserCommand, { type: "hello" | "clear" | "open" }>,
): void {
	if (c.type === "close") drop(g);
	else if (c.type === "cdp") g.relay?.receive(c.data);
	else if (c.type === "navigate") navigate(g, c.to);
	else if (c.type === "input") void g.relay?.input(c.input).catch(() => {});
	else if (c.type === "owner") {
		g.owner = c.owner;
		g.relay?.setOwner(c.owner);
	} else if (c.type === "in-use") {
		g.inUse = c.inUse;
		g.page?.setBackgroundThrottling(!c.inUse);
		g.relay?.setInUse(c.inUse);
		use();
	}
}

/** Serves the window's guests to the backend this app started, over its IPC. */
export function serveBrowser(backend: ChildProcess): void {
	const send = (event: DesktopBrowserEvent) => {
		if (backend.connected)
			backend.send({ kind: DESKTOP_BROWSER, ...event }, () => {});
	};
	channel = send;
	backend.on("message", (message: unknown) => {
		if (
			message &&
			typeof message === "object" &&
			"kind" in message &&
			message.kind === DESKTOP_BROWSER
		)
			command(message as unknown as DesktopBrowserCommand);
	});
	backend.once("exit", () => {
		if (channel !== send) return;
		channel = null;
		for (const g of [...guests.values()]) drop(g);
	});
	command({ type: "hello" });
}

/** Closing the window while an agent uses a tab hides it; the last use ending destroys it. */
export function hideWhileInUse(
	window: BrowserWindow,
	quitting: () => boolean,
): void {
	window.on("close", (event) => {
		if (quitting() || !anyInUse()) return;
		event.preventDefault();
		hidden = window;
		window.hide();
	});
	window.on("show", () => {
		if (hidden === window) hidden = null;
	});
}
export function attachBrowser(
	window: BrowserWindow,
	app: () => string,
	packaged: boolean,
): () => void {
	const host = window.webContents;
	const { session: profile } = browserSession();
	const focus = hostFocus(host);
	let attaching: Guest | null = null;
	const self: Holder = {
		send: (name, value) => {
			if (!host.isDestroyed()) host.send(name, value);
		},
		throttle: (on) => {
			if (!host.isDestroyed()) host.setBackgroundThrottling(on);
		},
		idle: () => {
			if (hidden !== window) return;
			hidden = null;
			window.destroy();
		},
	};
	/** The app page went away and its guests with it. */
	const lost = () => {
		if (holder !== self) return;
		holder = null;
		attaching = null;
		for (const g of [...guests.values()]) drop(g);
		emit({ type: "ready", window: false });
	};
	host.on("will-attach-webview", (event, prefs, params) => {
		const waiting = [...guests.values()].find((g) => !g.page) ?? null;
		const safe = guestPreferences(
			params,
			attaching ? null : (waiting?.token ?? null),
			!isAppOrigin(host.getURL(), app()),
			profile,
			packaged,
		);
		if (!safe) return event.preventDefault();
		attaching = waiting;
		for (const key of Object.keys(prefs)) Reflect.deleteProperty(prefs, key);
		Object.assign(prefs, safe);
		params.src = "about:blank";
		delete params.useragent;
		delete params.httpreferrer;
	});

	host.on("did-attach-webview", (_, page) => {
		const g = attaching;
		attaching = null;
		if (!g || guests.get(g.tab) !== g || page.session !== profile)
			return page.close();
		g.page = page;
		hold(g, page);
		announce();
	});

	const hold = (g: Guest, page: WebContents) => {
		const relay = new CdpRelay(
			page,
			focus,
			{
				cdp: (data) => emit({ type: "cdp", tab: g.tab, data }),
				humanInput: () => {
					g.owner = "human";
					emit({ type: "human-input", tab: g.tab });
				},
				close: () => drop(g),
			},
			g.owner,
		);
		const say = () => report(g);
		// A refused main-frame navigation is said once; a subframe's is dropped quietly (#977 OBJ-007).
		const guard = (event: Event, url: string, mainFrame = true) => {
			if (webUrl(url)) return;
			event.preventDefault();
			if (!mainFrame) return;
			g.refused = url;
			say();
		};
		page.once("destroyed", () => drop(g));
		page.once("render-process-gone", () => drop(g));
		let lastEscape = -Infinity;
		page.on("before-input-event", (event, input) => {
			if (relay.sendingKey) return;
			if (input.type !== "keyDown" || input.isAutoRepeat) return;
			const now = performance.now();
			if (input.key === "Escape" && now - lastEscape <= 500) {
				event.preventDefault();
				host.focus();
				host.send(BROWSER_CHANNEL.leave, g.tab);
				lastEscape = -Infinity;
			} else lastEscape = input.key === "Escape" ? now : -Infinity;
		});
		page.on("before-mouse-event", (event, mouse) => {
			// Electron's blink_converter.cc reports side buttons omitted by MouseInputEvent (#1411).
			const button: string | undefined = mouse.button;
			if (button !== "back" && button !== "forward") return;
			event.preventDefault();
			if (mouse.type === "mouseDown") navigate(g, button);
		});
		// The popup becomes a tab of the same thread; a page never opens a window itself.
		page.setWindowOpenHandler(({ url }) => {
			if (webUrl(url)) emit({ type: "popup", tab: g.tab, url });
			return { action: "deny" };
		});
		page.on("will-navigate", (event, url) => guard(event, url));
		page.on("will-redirect", (event, url, _inPlace, isMainFrame) =>
			guard(event, url, isMainFrame),
		);
		page.on("will-frame-navigate", (event) =>
			guard(event, event.url, event.isMainFrame),
		);
		page.on("will-attach-webview", (event) => event.preventDefault());
		// No identity leaves with a page: no client certificate, no saved login (#977 OBJ-008).
		page.on("select-client-certificate", (event, _url, _list, callback) => {
			event.preventDefault();
			// No argument declines; Electron's typing omits it (electronjs.org app docs).
			(callback as (certificate?: Electron.Certificate) => void)();
		});
		page.on("login", (event, _details, _auth, callback) => {
			event.preventDefault();
			callback();
			g.login = true;
			say();
		});
		page.on("did-start-navigation", (details) => {
			if (details.isMainFrame && !details.isSameDocument) g.login = false;
		});
		page.on("did-navigate", () => {
			g.refused = null;
		});
		for (const e of [
			"did-start-loading",
			"did-stop-loading",
			"did-navigate",
			"did-navigate-in-page",
			"page-title-updated",
		] as const)
			page.on(e as "did-stop-loading", say);
		page.once("dom-ready", () => {
			void relay.start().then(
				() => {
					if (guests.get(g.tab) !== g) return relay.dispose();
					// After the relay's own listeners, so an agent's press never closes the app's menus.
					page.on("before-mouse-event", (_event, mouse) => {
						if (mouse.type === "mouseDown" && g.owner === "human")
							host.send(BROWSER_CHANNEL.press, g.tab);
					});
					g.relay = relay;
					emit({ type: "attached", tab: g.tab });
					report(g);
				},
				() => drop(g),
			);
		});
	};

	const onMounted = (event: Electron.IpcMainEvent) => {
		if (!trustedSender(event, host, app())) return;
		const fresh = holder !== self;
		holder = self;
		announce();
		if (fresh) emit({ type: "ready", window: true });
	};
	ipcMain.on(BROWSER_CHANNEL.mounted, onMounted);
	const detach = () => {
		ipcMain.off(BROWSER_CHANNEL.mounted, onMounted);
		lost();
	};
	window.once("closed", detach);
	host.on("did-navigate", lost);
	return detach;
}
