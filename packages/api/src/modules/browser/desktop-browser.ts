// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Injectable, type OnModuleDestroy, Optional } from "@nestjs/common";
import { DESKTOP_BROWSER } from "@prismalens/config";
import {
	type BrowserGuest,
	type BrowserOwner,
	type DesktopBrowserCommand,
	type DesktopBrowserEvent,
	DesktopBrowserEventSchema,
} from "@prismalens/config/desktop-browser";
import type { Browser, Page } from "playwright-core";
import { type WebSocket, WebSocketServer } from "ws";
import * as clock from "../../core/clock.js";

/** How long the desktop's window has to show a new tab before it opens as frames instead. */
export const ATTACH_MS = 10_000;
const CLEAR_MS = 15_000;
const MAX_MESSAGE = 64 * 1024 * 1024;

/** The launcher's IPC; a test passes its own. */
export abstract class DesktopChannel {
	abstract send(command: DesktopBrowserCommand): void;
	abstract listen(listener: (message: unknown) => void): () => void;
}

/** Only a backend the desktop app started has one; under `pl up` nothing is sent or heard. */
function launcherChannel(): DesktopChannel | null {
	if (process.env.PRISMALENS_DESKTOP_UPDATE_IPC !== "1" || !process.send)
		return null;
	return {
		send: (command) => {
			if (process.connected)
				process.send?.({ kind: DESKTOP_BROWSER, ...command }, () => {});
		},
		listen: (listener) => {
			process.on("message", listener);
			return () => process.off("message", listener);
		},
	};
}

export interface GuestEvents {
	page(url: string, title: string, loading: boolean, guest: BrowserGuest): void;
	humanInput(): void;
	popup(url: string): void;
	/** The window lost the tab, or it was closed. */
	gone(): void;
}

export interface GuestTab {
	/** Its name in the desktop's window, which is not the thread's tab id. */
	slot: string;
	page: Page;
	on(events: GuestEvents): void;
	owner(owner: BrowserOwner): void;
	inUse(inUse: boolean): void;
	send(
		command:
			| Omit<Extract<DesktopBrowserCommand, { type: "navigate" }>, "tab">
			| Omit<Extract<DesktopBrowserCommand, { type: "input" }>, "tab">,
	): void;
	close(): void;
}

interface Held {
	attached: () => void;
	gone: () => void;
	cdp: (data: string) => void;
	events: GuestEvents | null;
	last: Extract<DesktopBrowserEvent, { type: "page" }> | null;
}

/**
 * Tabs the desktop app's window holds (#1411): the backend half of its IPC. Each tab's CDP goes
 * to Playwright through a one-connection socket on loopback, so no debugging port opens.
 */
@Injectable()
export class DesktopBrowser implements OnModuleDestroy {
	private window = false;
	private readonly held = new Map<string, Held>();
	private clearing: { id: number; settle: (ok: boolean) => void } | null = null;
	private clears = 0;
	private clearAnswer: Promise<boolean> | null = null;
	private readonly channel: DesktopChannel | null;
	private readonly off: (() => void) | undefined;
	private serial = 0;
	private readonly run = randomBytes(4).toString("hex");

	constructor(@Optional() channel?: DesktopChannel) {
		this.channel = channel ?? launcherChannel();
		this.off = this.channel?.listen((message) => this.hear(message));
		this.channel?.send({ type: "hello" });
	}

	onModuleDestroy(): void {
		this.off?.();
		for (const tab of [...this.held.values()]) tab.gone();
	}

	/** The desktop app started this backend, whatever its window does now. */
	get present(): boolean {
		return this.channel !== null;
	}

	/** Its window can hold a new tab now. */
	get ready(): boolean {
		return this.window;
	}

	private hear(message: unknown): void {
		if ((message as { kind?: unknown } | null)?.kind !== DESKTOP_BROWSER)
			return;
		const parsed = DesktopBrowserEventSchema.safeParse(message);
		if (!parsed.success) return;
		const e = parsed.data;
		if (e.type === "ready") {
			this.window = e.window;
			return;
		}
		if (e.type === "cleared") {
			if (this.clearing?.id === e.id) this.clearing.settle(e.ok);
			return;
		}
		const tab = this.held.get(e.tab);
		if (!tab) return;
		if (e.type === "attached") tab.attached();
		else if (e.type === "detached") tab.gone();
		else if (e.type === "cdp") tab.cdp(e.data);
		else if (e.type === "human-input") tab.events?.humanInput();
		else if (e.type === "popup") tab.events?.popup(e.url);
		else {
			tab.last = e;
			tab.events?.page(e.url, e.title, e.loading, e.guest);
		}
	}

	/** A new tab in the desktop's window, or null when it did not attach in time. */
	async open(owner: BrowserOwner): Promise<GuestTab | null> {
		const channel = this.channel;
		if (!channel || !this.window) return null;
		const tab = `g${this.run}-${++this.serial}`;
		const secret = `/${randomBytes(32).toString("base64url")}`;
		const server = new WebSocketServer({
			host: "127.0.0.1",
			port: 0,
			path: secret,
			maxPayload: MAX_MESSAGE,
		});
		let socket: WebSocket | null = null;
		let browser: Browser | null = null;
		const held: Held = {
			attached: () => {},
			gone: () => {},
			cdp: (data) => socket?.send(data),
			events: null,
			last: null,
		};
		let ended = false;
		const end = () => {
			if (ended) return;
			ended = true;
			this.held.delete(tab);
			held.attached();
			socket?.close();
			server.close();
			void browser?.close().catch(() => {});
			held.events?.gone();
		};
		held.gone = end;
		this.held.set(tab, held);
		const close = () => {
			channel.send({ type: "close", tab });
			end();
		};
		const attached = new Promise<void>((resolve) => {
			held.attached = resolve;
		});
		const timeout = clock.setTimeout(close, ATTACH_MS);
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("listening", resolve);
				server.once("error", reject);
			});
			server.once("connection", (ws) => {
				socket = ws;
				// One connection, ever: the listener closes while this socket stays.
				server.close();
				ws.on("message", (data) =>
					channel.send({ type: "cdp", tab, data: data.toString() }),
				);
				ws.once("close", close);
				ws.on("error", () => {});
			});
			channel.send({ type: "open", tab, owner });
			await attached;
			if (ended) return null;
			const { chromium } = await import("playwright-core");
			const { port } = server.address() as AddressInfo;
			browser = await chromium.connectOverCDP(
				`ws://127.0.0.1:${port}${secret}`,
				{ timeout: ATTACH_MS },
			);
			const page = browser.contexts()[0]?.pages()[0];
			if (!page || ended) {
				close();
				return null;
			}
			return {
				slot: tab,
				page,
				on: (events) => {
					held.events = events;
					if (ended) events.gone();
					else if (held.last)
						events.page(
							held.last.url,
							held.last.title,
							held.last.loading,
							held.last.guest,
						);
				},
				owner: (next) => channel.send({ type: "owner", tab, owner: next }),
				inUse: (inUse) => channel.send({ type: "in-use", tab, inUse }),
				send: (command) => channel.send({ ...command, tab }),
				close,
			};
		} catch {
			close();
			return null;
		} finally {
			clock.clearTimeout(timeout);
		}
	}

	/** Signs the desktop's browser out of every site; false when it did not. */
	clear(): Promise<boolean> {
		if (!this.channel) return Promise.resolve(false);
		// A clear asked for while one runs shares its answer.
		if (this.clearAnswer) return this.clearAnswer;
		const id = ++this.clears;
		this.clearAnswer = new Promise<boolean>((resolve) => {
			const settle = (ok: boolean) => {
				clock.clearTimeout(timer);
				this.clearing = null;
				this.clearAnswer = null;
				resolve(ok);
			};
			const timer = clock.setTimeout(() => settle(false), CLEAR_MS);
			this.clearing = { id, settle };
		});
		const answer = this.clearAnswer;
		this.channel.send({ type: "clear", id });
		return answer;
	}
}
