// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type BrowserWindow, shell } from "electron";
import { isAppOrigin, webUrl } from "./browser.js";

export {
	attachBrowser,
	hideWhileInUse,
	serveBrowser,
} from "./browser-guest.js";

export function navigateWindow(
	window: BrowserWindow,
	base: string,
	path: string,
) {
	if (
		!window.webContents.isCrashed() &&
		isAppOrigin(window.webContents.getURL(), base)
	)
		window.webContents.send("prismalens:route", path);
	else void window.loadURL(base + path);
}

/** The app window never leaves the backend's origin: the preload's bridge is only for it (#973). */
export function guardAppWindow(window: BrowserWindow, app: () => string) {
	window.webContents.on("will-redirect", (event, url, _inPlace, mainFrame) => {
		if (mainFrame && !isAppOrigin(url, app())) event.preventDefault();
	});
	window.webContents.on("will-navigate", (event, url) => {
		if (isAppOrigin(url, app())) return;
		event.preventDefault();
		if (webUrl(url)) void shell.openExternal(url);
	});
}
