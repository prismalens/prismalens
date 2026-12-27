// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "@xterm/xterm/css/xterm.css";
import {
	TERMINAL_SOCKET_PATH,
	TerminalServerFrameSchema,
} from "@prismalens/wire";
import { FitAddon } from "@xterm/addon-fit";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useHost } from "@/lib/host/session";
import { ownError } from "@/lib/save-errors";
import { chunkTerminalInput } from "@/lib/terminal/input";
import { terminalKey } from "@/lib/terminal/key";
import { isSoon, terminalStore } from "@/lib/terminal/store";

const FONT_SIZE = 13;
const FONT_WAIT_MS = 3_000;

const MODIFIERS = new Set([
	"Alt",
	"AltGraph",
	"CapsLock",
	"Control",
	"Meta",
	"Shift",
]);

/** Ctrl with one of these runs the shell's line, as Enter does. */
const RUNS_LINE = new Set(["j", "m", "o"]);

/** A key meant for the shell: not a modifier alone, nor an app shortcut. AltGr reads as Ctrl+Alt. */
const typed = (e: KeyboardEvent): boolean =>
	!MODIFIERS.has(e.key) &&
	(e.altKey ||
		!(e.ctrlKey || e.metaKey) ||
		(e.ctrlKey && RUNS_LINE.has(e.key.toLowerCase())));

/** A staged command's line keeps focus, and a shell the page brought up takes none. */
function takesFocus(tabId: number): boolean {
	const { tabs, quiet } = terminalStore.get();
	return quiet !== tabId && !tabs.find((t) => t.id === tabId)?.draft;
}

/** Reads the app's tokens so the terminal follows light and dark like every other surface. */
function themeFromTokens(): {
	background: string;
	foreground: string;
	cursor: string;
	selectionBackground: string;
} {
	const css = getComputedStyle(document.documentElement);
	const token = (name: string) => css.getPropertyValue(name).trim();
	return {
		background: token("--surface-1"),
		foreground: token("--text-1"),
		cursor: token("--text-1"),
		selectionBackground: token("--surface-4"),
	};
}

/**
 * One shell on the host (#931). It lives exactly as long as its socket: a
 * reload or a closed tab ends the shell, so there is no replay to sanitise.
 * Output is acknowledged after xterm writes it; the server pauses the shell
 * while too much is unacknowledged.
 */
export function TerminalView({
	tabId,
	active,
}: {
	tabId: number;
	active: boolean;
}) {
	const { client } = useHost();
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Terminal | null>(null);
	const fit = useRef<FitAddon | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const activeNow = useRef(active);
	activeNow.current = active;

	useEffect(() => {
		const el = host.current;
		if (!el) return;
		const start = (el: HTMLDivElement, fontFamily: string): (() => void) => {
			const xterm = new Terminal({
				fontFamily,
				fontSize: FONT_SIZE,
				cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
				allowProposedApi: true,
				theme: themeFromTokens(),
				scrollback: 5000,
			});
			const fitter = new FitAddon();
			xterm.loadAddon(fitter);
			xterm.loadAddon(new WebLinksAddon());
			xterm.loadAddon(new UnicodeGraphemesAddon());
			xterm.unicode.activeVersion = "15-graphemes";
			xterm.open(el);
			// The DOM renderer draws box, block and powerline glyphs from the font, which lacks them.
			try {
				const webgl = new WebglAddon();
				webgl.onContextLoss(() => webgl.dispose());
				xterm.loadAddon(webgl);
			} catch {}
			fitter.fit();
			term.current = xterm;
			fit.current = fitter;
			if (activeNow.current && takesFocus(tabId)) xterm.focus();

			let socket: WebSocket | null = null;
			let disposed = false;
			const send = (
				frame: Parameters<typeof terminalStore.send>[1],
			): boolean => {
				if (socket?.readyState !== WebSocket.OPEN) return false;
				socket.send(JSON.stringify(frame));
				return true;
			};
			const detach = terminalStore.attachSender(tabId, send);
			const input = xterm.onData((d) => {
				for (const chunk of chunkTerminalInput(d)) send({ t: "in", d: chunk });
			});
			const resized = xterm.onResize(({ cols, rows }) =>
				send({ t: "resize", cols, rows }),
			);

			void (async () => {
				try {
					const { ticket } = await ownError(
						"The terminal says it did not connect",
						client.terminal.ticket({
							key: terminalKey(),
						}),
					);
					if (disposed) return;
					const scheme = location.protocol === "https:" ? "wss" : "ws";
					const place = terminalStore.placeFor(tabId);
					// The tab now waits for that folder; its shell starts with the next view.
					if (isSoon(place)) return;
					const tab = terminalStore.get().tabs.find((t) => t.id === tabId);
					const query = new URLSearchParams({
						ticket,
						cols: String(xterm.cols),
						rows: String(xterm.rows),
						...(place &&
							("thread" in place
								? { thread: place.thread }
								: {
										project: place.project,
										...(place.member ? { member: place.member } : {}),
									})),
						...(tab?.starting ? { script: tab.scriptId ?? "1" } : {}),
					});
					socket = new WebSocket(
						`${scheme}://${location.host}${TERMINAL_SOCKET_PATH}?${query}`,
					);
					socket.binaryType = "arraybuffer";
					socket.onopen = () => terminalStore.connected(tabId);
					socket.onmessage = (event) => {
						if (typeof event.data === "string") {
							const frame = TerminalServerFrameSchema.safeParse(
								JSON.parse(event.data),
							);
							if (frame.success && frame.data.t === "exit")
								terminalStore.markExited(tabId, frame.data.code);
							return;
						}
						const bytes = new Uint8Array(event.data as ArrayBuffer);
						xterm.write(bytes, () => send({ t: "ack", n: bytes.length }));
					};
					socket.onclose = () => {
						if (
							!disposed &&
							terminalStore.get().tabs.find((t) => t.id === tabId)?.exitCode ===
								undefined
						)
							terminalStore.markExited(tabId, null);
					};
				} catch {
					if (!disposed)
						setProblem(
							"The terminal couldn't start. Close this tab and open a new one.",
						);
				}
			})();

			const observer = new ResizeObserver(() => fitter.fit());
			observer.observe(el);
			const retheme = new MutationObserver(() => {
				xterm.options.theme = themeFromTokens();
			});
			retheme.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ["class"],
			});

			return () => {
				disposed = true;
				observer.disconnect();
				retheme.disconnect();
				input.dispose();
				resized.dispose();
				detach();
				socket?.close();
				xterm.dispose();
				term.current = null;
			};
		};
		let stop: (() => void) | null = null;
		let gone = false;
		const fontFamily =
			getComputedStyle(document.documentElement)
				.getPropertyValue("--font-mono")
				.trim() || "monospace";
		// xterm measures its cell once, at open, so it waits for the font; one that never settles
		// must not hold the shell back, so past FONT_WAIT_MS it draws with what loaded.
		void Promise.race([
			document.fonts?.load(`${FONT_SIZE}px ${fontFamily}`) ?? Promise.resolve(),
			new Promise((r) => setTimeout(r, FONT_WAIT_MS)),
		])
			.catch(() => {})
			.then(() => {
				if (!gone) stop = start(el, fontFamily);
			});
		return () => {
			gone = true;
			stop?.();
		};
	}, [tabId]);

	useEffect(() => {
		if (!active) return;
		fit.current?.fit();
		if (takesFocus(tabId)) term.current?.focus();
	}, [active, tabId]);

	return (
		<div className="flex min-h-0 flex-1 flex-col" hidden={!active}>
			{problem ? (
				<p className="p-3 text-text-2 text-body">{problem}</p>
			) : (
				// Read here, not from xterm's onData: that also carries its own replies to the shell.
				<div
					ref={host}
					className="min-h-0 flex-1 px-2 py-1"
					onKeyDownCapture={(e) => typed(e) && terminalStore.markUsed(tabId)}
					onPasteCapture={() => terminalStore.markUsed(tabId)}
				/>
			)}
		</div>
	);
}
