// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	browserState,
	browserUrl,
	guestPreferences,
	isAppOrigin,
	isGo,
	trustedSender,
	webUrl,
} from "./browser.js";

describe("browserUrl", () => {
	it.each([
		"https://grafana.internal/d/checkout",
		"http://127.0.0.1:9090/graph",
		"http://localhost:3000/",
		"http://10.0.0.5/health",
		"http://[::1]:8080/",
	])("opens %s, as T3 Code and Traycer do", (url) => {
		expect(browserUrl(url)?.href).toBe(new URL(url).href);
	});

	it.each([
		["localhost:3000/x", "http://localhost:3000/x"],
		["127.0.0.1:9090", "http://127.0.0.1:9090/"],
		["[::1]:8080", "http://[::1]:8080/"],
		["grafana.internal:3000", "https://grafana.internal:3000/"],
	])("reads %s with a port as an address, loopback as http (#977 OBJ-014)", (raw, href) => {
		expect(browserUrl(raw)?.href).toBe(href);
	});

	it("reads a bare host as https", () => {
		expect(browserUrl("grafana.example.com/d/x")?.href).toBe(
			"https://grafana.example.com/d/x",
		);
	});

	it.each([
		"file:///etc/passwd",
		"javascript:alert(1)",
		"data:text/html,<script>1</script>",
		"chrome://settings",
		"devtools://devtools/bundled/inspector.html",
		"view-source:https://example.com",
		"about:blank",
		"blob:https://example.com/1",
		"https://user:pass@example.com/",
		"ftp://example.com/",
		"",
		"   ",
	])("refuses %j", (url) => {
		expect(browserUrl(url)).toBeNull();
	});
});

describe("guestPreferences", () => {
	const fakeSession = { id: "guest" } as unknown as Electron.Session;
	const token = "tok-123";

	it("isolates the guest: sandboxed, no Node, no preload, and attaches the given session", () => {
		const prefs = guestPreferences(
			{ src: `about:blank#${token}` },
			token,
			false,
			fakeSession,
			true,
		);
		expect(prefs).not.toBeNull();
		expect(prefs?.sandbox).toBe(true);
		expect(prefs?.contextIsolation).toBe(true);
		expect(prefs?.nodeIntegration).toBe(false);
		expect(prefs?.nodeIntegrationInSubFrames).toBe(false);
		expect(prefs?.nodeIntegrationInWorker).toBe(false);
		expect(prefs?.webviewTag).toBe(false);
		expect(prefs?.preload).toBeUndefined();
		expect(prefs?.webSecurity).toBe(true);
		expect(prefs?.allowRunningInsecureContent).toBe(false);
		expect(prefs?.session).toBe(fakeSession);
		expect("partition" in (prefs ?? {})).toBe(false);
		expect(prefs?.devTools).toBe(false);
		expect(prefs?.spellcheck).toBe(false);
		expect(prefs?.disableDialogs).toBe(true);
	});

	it("enables devTools when unpackaged", () => {
		const prefs = guestPreferences(
			{ src: `about:blank#${token}` },
			token,
			false,
			fakeSession,
			false,
		);
		expect(prefs?.devTools).toBe(true);
	});

	it.each([
		["null token", { src: "about:blank#null" }, null, false],
		["connected window", { src: `about:blank#${token}` }, token, true],
		["missing src", {}, token, false],
		["bare about:blank", { src: "about:blank" }, token, false],
		["wrong token in src", { src: "about:blank#other" }, token, false],
		["extra query on src", { src: `about:blank#${token}?a=1` }, token, false],
		["http src", { src: "https://example.com/" }, token, false],
		["truthy partition", { src: `about:blank#${token}`, partition: "persist:evil" }, token, false],
		["truthy preload", { src: `about:blank#${token}`, preload: "/evil.js" }, token, false],
		["truthy nodeintegration", { src: `about:blank#${token}`, nodeintegration: true }, token, false],
	])("refuses attach on %s", (_label, params, tok, connected) => {
		expect(guestPreferences(params, tok, connected, fakeSession, true)).toBeNull();
	});
});

describe("webUrl", () => {
	it.each([
		"tel:123",
		"ms-settings:",
		"someapp:/path",
		"mailto:ops@example.com",
		"localhost:3000",
	])("a navigation to %j is not a web page (#977 OBJ-017)", (url) => {
		expect(webUrl(url)).toBeNull();
	});
	it("takes a full http(s) URL as it is", () => {
		expect(webUrl("http://127.0.0.1:9090/x")?.href).toBe(
			"http://127.0.0.1:9090/x",
		);
	});
});

describe("trustedSender", () => {
	const app = "http://127.0.0.1:3001";
	const main = { id: 1 };
	const frame = (url: string, parent: unknown = null) => ({ url, parent });
	it("takes a message from the app's own top frame in the app window", () => {
		expect(
			trustedSender({ sender: main, senderFrame: frame(`${app}/incidents`) }, main, app),
		).toBe(true);
	});
	it.each([
		["another webContents", { sender: { id: 2 }, senderFrame: frame(`${app}/`) }],
		["a foreign origin in the window", { sender: main, senderFrame: frame("https://evil.example/") }],
		["a look-alike origin", { sender: main, senderFrame: frame("http://127.0.0.1:3001.evil/") }],
		["a subframe", { sender: main, senderFrame: frame(`${app}/`, {}) }],
		["no frame", { sender: main, senderFrame: null }],
	])("refuses %s", (_name, event) => {
		expect(trustedSender(event, main, app)).toBe(false);
	});
});

describe("isGo", () => {
	it("takes the four moves, a state request and a clear, nothing else", () => {
		for (const g of ["back", "forward", "reload", "external", "state", "clear"])
			expect(isGo(g)).toBe(true);
		expect(isGo("close")).toBe(false);
	});
});

describe("isAppOrigin", () => {
	it("compares origins, not prefixes", () => {
		const app = "http://127.0.0.1:3001";
		expect(isAppOrigin("http://127.0.0.1:3001/settings", app)).toBe(true);
		expect(isAppOrigin("http://127.0.0.1:3001.evil/", app)).toBe(false);
		expect(isAppOrigin("not a url", app)).toBe(false);
	});
});

describe("browserState", () => {
	const none = { refused: null, popup: null, login: false };
	const page = {
		getURL: () => "https://example.com/",
		getTitle: () => "Example",
		isLoading: () => true,
		navigationHistory: { canGoBack: () => true, canGoForward: () => false },
	};

	it("says a refusal before any view exists, with an idle page (#977)", () => {
		expect(browserState(undefined, { ...none, refused: "file:///etc/passwd" })).toEqual({
			url: "",
			title: "",
			canGoBack: false,
			canGoForward: false,
			loading: false,
			refused: "file:///etc/passwd",
			popup: null,
			login: false,
		});
	});

	it("answers null when there is no view and nothing was refused", () => {
		expect(browserState(undefined, none)).toBeNull();
	});

	it("reads the page when there is a view, refusal or not", () => {
		expect(browserState(page, { ...none, popup: "https://example.com/p" })).toEqual({
			url: "https://example.com/",
			title: "Example",
			canGoBack: true,
			canGoForward: false,
			loading: true,
			refused: null,
			popup: "https://example.com/p",
			login: false,
		});
	});
});
