// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { app, type Session, session } from "electron";
import {
	acquireBrowserLock,
	ensureAppDataDir,
	homeTree,
} from "prismalens/host/config";
import { prepareProfileDirectory } from "./browser-permissions.js";

interface BrowserProfile {
	session: Session;
	temporary: "locked" | "unavailable" | null;
}
let current: BrowserProfile | undefined;

let guestPath: string | undefined;
let temporary: BrowserProfile["temporary"] = "unavailable";

export function prepareBrowserSession(): void {
	let release: (() => void) | null = null;
	try {
		release = acquireBrowserLock(ensureAppDataDir());
		if (!release) {
			temporary = "locked";
			return;
		}
		const path = homeTree.browserDesktop();
		const root = prepareProfileDirectory(path);
		// The macOS network sandbox only grants cookie writes inside sessionData (#1520).
		app.setPath("sessionData", root);
		app.once("quit", release);
		guestPath = path;
	} catch (error) {
		release?.();
		console.warn(
			"Browser sign-ins are temporary because the profile could not be secured.",
			error,
		);
	}
}

function openProfile(): BrowserProfile {
	if (guestPath) {
		try {
			return { session: session.fromPath(guestPath), temporary: null };
		} catch (error) {
			console.warn("Could not open the browser profile.", error);
		}
	}
	return { session: session.fromPartition("browser-temporary"), temporary };
}

function navigationHints(profile: Session, major: number) {
	const symbols = " (:-./);=?_";
	const brand = `Not${symbols[major % 11]}A${symbols[(major + 1) % 11]}Brand`;
	const brands = [
		`"${brand}";v="${[8, 99, 24][major % 3]}"`,
		`"Chromium";v="${major}"`,
	];
	if (major % 2) brands.reverse();
	const platform =
		process.platform === "win32"
			? "Windows"
			: process.platform === "darwin"
				? "macOS"
				: "Linux";
	profile.webRequest.onBeforeSendHeaders(
		{ urls: ["https://*/*", "http://*/*"] },
		({ resourceType, requestHeaders, url }, done) => {
			if (resourceType !== "mainFrame" && resourceType !== "subFrame")
				return done({});
			const { protocol, hostname } = new URL(url);
			if (
				protocol !== "https:" &&
				!/^(?:127(?:\.\d+){3}$|(?:.*\.)?localhost$|\[::1\]$)/.test(hostname)
			)
				return done({});
			if (
				Object.keys(requestHeaders).some(
					(key) => key.toLowerCase() === "sec-ch-ua",
				)
			)
				return done({});
			done({
				requestHeaders: {
					...requestHeaders,
					"sec-ch-ua": brands.join(", "),
					"sec-ch-ua-platform": JSON.stringify(platform),
					"sec-ch-ua-mobile": "?0",
				},
			});
		},
	);
}

export function browserSession(): BrowserProfile {
	if (current) return current;
	const original = app.userAgentFallback;
	const major = Number.parseInt(process.versions.chrome, 10);
	// Workers read the process fallback. Keep the app on its original identity (#1411).
	session.defaultSession.setUserAgent(original);
	app.userAgentFallback = original.replace(
		/(?<=\(KHTML, like Gecko\) ).*?(?= Safari\/)/,
		`Chrome/${major}.0.0.0`,
	);
	const opened = openProfile();
	const profile = opened.session;
	profile.setUserAgent(app.userAgentFallback);
	navigationHints(profile, major);
	profile.setPermissionRequestHandler((_wc, _permission, callback) =>
		callback(false),
	);
	profile.setPermissionCheckHandler(() => false);
	profile.setDevicePermissionHandler(() => false);
	profile.on("will-download", (event) => event.preventDefault());
	profile.protocol.handle("file", () => new Response(null, { status: 403 }));
	current = opened;
	return opened;
}

export async function flushBrowserSession(): Promise<void> {
	if (!current) return;
	current.session.flushStorageData();
	await current.session.cookies.flushStore();
}
