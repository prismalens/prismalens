// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { type BrowserWindow, clipboard, webContents } from "electron";
import type { SmokeCommand } from "./smoke-control.js";

type BrowserCommand = Extract<
	SmokeCommand,
	{ op: "api" | "browser-read" | "browser-type" | "browser-paste" }
>;

const MARK = process.platform === "darwin" ? "meta" : "control";

/** The packed browser proof's hands: the window's own API calls, and real input on its one tab. */
export async function runBrowserSmoke(
	command: BrowserCommand,
	window: BrowserWindow | null,
): Promise<unknown> {
	if (!window) throw new Error("No main window");
	if (command.op === "api") {
		const { method, path, body } = command;
		return window.webContents.executeJavaScript(
			`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, ${
				body === undefined
					? ""
					: `headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))}`
			} }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))`,
		);
	}
	const guests = webContents
		.getAllWebContents()
		.filter((c) => c.getType() === "webview");
	const [page] = guests;
	if (!page || guests.length > 1)
		throw new Error(`${guests.length} browser tabs, not one`);
	if (command.op === "browser-read")
		return page.executeJavaScript(command.script);
	if (command.op === "browser-type") {
		for (const keyCode of command.text) {
			page.sendInputEvent({ type: "keyDown", keyCode });
			page.sendInputEvent({ type: "char", keyCode });
			page.sendInputEvent({ type: "keyUp", keyCode });
		}
		return null;
	}
	clipboard.writeText(command.text);
	page.sendInputEvent({ type: "keyDown", keyCode: "V", modifiers: [MARK] });
	page.sendInputEvent({ type: "keyUp", keyCode: "V", modifiers: [MARK] });
	// On macOS the shortcut is the Edit menu's, which a synthetic key does not reach.
	if (process.platform === "darwin") page.paste();
	return null;
}
