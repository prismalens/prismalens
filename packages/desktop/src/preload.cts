// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// CommonJS and self-contained on purpose: a sandboxed preload can neither be
// an ES module nor require a sibling file. The channel matches `chrome.ts`.
import { contextBridge, ipcRenderer } from "electron";

function subscribe<T>(channel: string) {
	return (listener: (value: T) => void) => {
		const receive = (_event: unknown, value: T) => listener(value);
		ipcRenderer.on(channel, receive);
		return () => {
			ipcRenderer.off(channel, receive);
		};
	};
}

// A desktop command can arrive after document load but before React mounts.
let route: ((path: string) => void) | undefined;
const pending: string[] = [];
subscribe<string>("prismalens:route")((path) => {
	if (route) route(path);
	else pending.push(path);
});

// The browser's channels match `browser.ts` (#973); main checks every sender.
contextBridge.exposeInMainWorld("prismalensDesktop", {
	platform: process.platform,
	keepAwake: (enabled?: boolean) =>
		ipcRenderer.invoke("prismalens:keep-awake", enabled),
	update: (action: "status" | "check" | "restart") =>
		ipcRenderer.invoke("prismalens:update", action),
	setTheme: (theme: "light" | "dark") =>
		ipcRenderer.send("prismalens:theme", theme),
	pickFolder: (): Promise<unknown> =>
		ipcRenderer.invoke("prismalens:pick-folder"),
	terminalKey: (): string | undefined =>
		ipcRenderer.sendSync("prismalens:terminal-key") ?? undefined,
	onTerminalKey: (listener: () => void) => {
		const on = () => listener();
		ipcRenderer.on("prismalens:terminal-key-changed", on);
		return () => {
			ipcRenderer.off("prismalens:terminal-key-changed", on);
		};
	},
	onRoute: (listener: (path: string) => void) => {
		route = listener;
		for (const path of pending.splice(0)) listener(path);
		return () => {
			if (route === listener) route = undefined;
		};
	},
	...(process.argv.includes("--pl-browser")
		? {
				browser: {
					owner: (id: string) =>
						ipcRenderer.send("prismalens:browser:owner", id),
					onGuest: subscribe<string | null>("prismalens:browser:guest"),
					onPress: subscribe<void>("prismalens:browser:press"),
					onLeave: subscribe<void>("prismalens:browser:leave"),
					open: (url: string) =>
						ipcRenderer.send("prismalens:browser:open", url),
					go: (
						to: "back" | "forward" | "reload" | "external" | "state" | "clear",
					) => ipcRenderer.send("prismalens:browser:go", to),
					onState: subscribe<unknown>("prismalens:browser:state"),
				},
			}
		: {}),
});
