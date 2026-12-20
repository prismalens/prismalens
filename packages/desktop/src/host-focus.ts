// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { Input, WebContents } from "electron";

/** The app page's own focus around an agent's press in a guest (#1411). */
export interface HostFocus {
	/** Takes the keys on their way to the app page, which its moving focus could lose; returns the stop. */
	hold(take: (key: Input) => void): () => void;
	save(): Promise<void>;
	/** False when the app's field could not get focus back. */
	restore(): Promise<boolean>;
	replay(key: Input): void;
}

const SAVED = "globalThis.__plGuestFocus";

/** Page focus only: `webContents.focus()` would raise the window over another app. */
export function hostFocus(host: WebContents): HostFocus {
	const run = async (code: string): Promise<unknown> =>
		host.isDestroyed()
			? false
			: host.executeJavaScript(code).catch(() => false);
	return {
		hold: (take) => {
			const onKey = (event: { preventDefault(): void }, key: Input) => {
				// An input method owns its composition, and a replay would break it.
				if (key.isComposing) return;
				event.preventDefault();
				take(key);
			};
			host.on("before-input-event", onKey);
			return () => {
				if (!host.isDestroyed()) host.off("before-input-event", onKey);
			};
		},
		save: async () => {
			await run(
				`(() => { const a = document.activeElement;
				${SAVED} = a && a.tagName !== "WEBVIEW" ? a : null; })()`,
			);
		},
		restore: async () =>
			(await run(
				`(() => { const saved = ${SAVED}; delete ${SAVED};
				const now = document.activeElement;
				if (now?.tagName !== "WEBVIEW") return true;
				if (saved && saved !== document.body && saved.isConnected) saved.focus({ preventScroll: true });
				else now.blur();
				return document.activeElement?.tagName !== "WEBVIEW"; })()`,
			)) === true,
		replay: (key) => {
			if (host.isDestroyed()) return;
			const modifiers = (["shift", "control", "alt", "meta"] as const).filter(
				(m) => key[m],
			);
			const keyCode = key.key.replace(/^Arrow/, "");
			host.sendInputEvent({
				type: key.type === "keyUp" ? "keyUp" : "rawKeyDown",
				keyCode,
				modifiers,
			});
			const text = key.key === "Enter" ? "\r" : key.key;
			if (
				key.type === "keyDown" &&
				text.length === 1 &&
				// Windows reports AltGr, which types, as Control and Alt.
				(!key.control || key.alt) &&
				!key.meta
			)
				host.sendInputEvent({ type: "char", keyCode: text, modifiers });
		},
	};
}
