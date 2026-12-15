// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homeTree } from "@prismalens/config";
import { app, type Session, session } from "electron";

interface BrowserProfile {
	session: Session;
	temporary: "locked" | "unavailable" | null;
}
let current: BrowserProfile | undefined;

function openProfile(): BrowserProfile {
	let lock: DatabaseSync | undefined;
	try {
		const path = homeTree.browserDesktop();
		mkdirSync(path, { recursive: true });
		// SQLite holds the OS lock across windows and releases it even after a crash (#1411).
		lock = new DatabaseSync(join(path, "profile.lock"));
		lock.exec("BEGIN EXCLUSIVE");
		const profile = session.fromPath(path);
		app.once("quit", () => lock?.close());
		return { session: profile, temporary: null };
	} catch (error) {
		lock?.close();
		const busy =
			error instanceof Error && "errcode" in error && error.errcode === 5;
		return {
			session: session.fromPartition("browser-temporary"),
			temporary: busy ? "locked" : "unavailable",
		};
	}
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
