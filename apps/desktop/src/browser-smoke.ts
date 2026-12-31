// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { DEVICE_KEY_HEADER } from "@prismalens/wire";
import {
	type BrowserWindow,
	clipboard,
	type WebContents,
	webContents,
} from "electron";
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
			`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { "content-type": "application/json", ${JSON.stringify(DEVICE_KEY_HEADER)}: window.prismalensDesktop.deviceKey() ?? "" }, ${
				body === undefined
					? ""
					: `body: ${JSON.stringify(JSON.stringify(body))}`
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
	if (process.platform === "darwin") await pasteFromMenu(page);
	return null;
}

/** On macOS the shortcut is the Edit menu's, which pastes in the page that has the focus: a press gives it. */
async function pasteFromMenu(page: WebContents): Promise<void> {
	const { x, y } = await page.executeJavaScript(
		"(() => { const r = document.activeElement.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()",
	);
	const press = { x, y, button: "left", clickCount: 1 } as const;
	page.sendInputEvent({ type: "mouseDown", ...press });
	page.sendInputEvent({ type: "mouseUp", ...press });
	const end = Date.now() + 5_000;
	while (!page.focusedFrame && Date.now() < end)
		await new Promise((resolve) => setTimeout(resolve, 50));
	if (!page.focusedFrame) throw new Error("The pressed page took no focus");
	page.paste();
}
