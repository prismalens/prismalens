// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	BrowserOwner,
	DesktopBrowserCommand,
	DesktopBrowserEvent,
} from "@prismalens/wire/config/desktop-browser";
import type { CDPSession, Page } from "playwright-core";
import {
	type Engine,
	launchEngine,
} from "../../../src/host/browser/browser-engine.js";
import { DESKTOP_BROWSER } from "../../../src/host/config/index.js";

/** The peer's page size, deliberately not the host engine's 1280x800. */
export const PEER_SIZE = { width: 900, height: 640 } as const;

const NAVIGATES = new Set([
	"Page.navigate",
	"Page.navigateToHistoryEntry",
	"Page.reload",
]);

interface Command {
	id: number;
	method: string;
	params?: Record<string, unknown>;
	sessionId?: string;
}

interface PeerTab {
	page: Page;
	owner: BrowserOwner;
	targetId: string;
	/** Each CDP session Playwright holds, over its own real one on the same page. */
	sessions: Map<string, Promise<CDPSession>>;
	browserSessions: Set<string>;
	serial: number;
}

// The leading message Playwright gives a navigation a later one or a close cut short;
// anchored so a URL in the message cannot match.
const ABORTED_NAVIGATION =
	/^page\.\w+: (net::ERR_ABORTED|[Ff]rame was detached|Navigation failed because page was closed|Target page, context or browser has been closed|Navigation to ".*" is interrupted by another navigation to ".*"$)/;

/**
 * The desktop app's side of the browser channel (#1411) over a real Chromium page: it shows
 * Playwright that one page and refuses the agent's input while the person has control.
 */
export class DesktopPeer {
	private listener: ((message: unknown) => void) | null = null;
	private engine: Engine | null = null;
	private profile = "";
	readonly tabs = new Map<string, PeerTab>();
	/** Every command the backend sent, in order. */
	readonly heard: DesktopBrowserCommand[] = [];
	/** Every `Input.*` command Playwright asked for, refused ones included. */
	readonly inputs: Array<{ tab: string; method: string; owner: BrowserOwner }> =
		[];
	/** `ready`'s answer: whether the main window can hold a new tab. */
	window = true;
	/** False: an `open` is never answered, so the tab never attaches. */
	attaches = true;
	clears = true;
	/** Set: each `cleared` answer waits here until the test sends it. */
	heldClears: Array<() => void> | null = null;

	async start(): Promise<void> {
		this.profile = mkdtempSync(join(tmpdir(), "pl-peer-"));
		this.engine = await launchEngine(this.profile, [], 45_000);
		if (!this.engine) throw new Error("no browser engine for the desktop peer");
	}

	async stop(): Promise<void> {
		this.listener = null;
		this.tabs.clear();
		await this.engine?.context.close();
		this.engine = null;
		rmSync(this.profile, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 200,
		});
	}

	/** Counts the fixture site's sign-in (`seen=1`) and every other cookie, so no failure prints a value. */
	async cookieCounts(): Promise<{ site: number; others: number }> {
		const cookies = (await this.engine?.context.cookies()) ?? [];
		const site = cookies.filter(
			(c) => c.domain === "127.0.0.1" && c.name === "seen" && c.value === "1",
		).length;
		return { site, others: cookies.length - site };
	}

	// The DesktopChannel seam -------------------------------------------------

	send(command: DesktopBrowserCommand): void {
		this.heard.push(command);
		setImmediate(() => void this.handle(command));
	}

	listen(listener: (message: unknown) => void): () => void {
		this.listener = listener;
		return () => {
			this.listener = null;
		};
	}

	private tell(event: DesktopBrowserEvent): void {
		setImmediate(() => this.listener?.({ kind: DESKTOP_BROWSER, ...event }));
	}

	// What the person and the window do ---------------------------------------

	setWindow(window: boolean): void {
		this.window = window;
		this.tell({ type: "ready", window });
	}

	/** The person clicks in the page: the agent's input stops first, then the backend hears. */
	personActs(tab: string): void {
		this.must(tab).owner = "human";
		this.tell({ type: "human-input", tab });
	}

	/** The page opens a window, as `window.open` or a link with a target. */
	opensPopup(tab: string, url: string): void {
		this.must(tab);
		this.tell({ type: "popup", tab, url });
	}

	/** The guest is gone: its window reloaded or its page crashed. */
	async lose(tab: string): Promise<void> {
		const held = this.must(tab);
		this.tabs.delete(tab);
		this.tell({ type: "detached", tab });
		await held.page.close();
	}

	must(tab: string): PeerTab {
		const held = this.tabs.get(tab);
		if (!held) throw new Error(`the peer holds no tab ${tab}`);
		return held;
	}

	// Commands ----------------------------------------------------------------

	private async handle(c: DesktopBrowserCommand): Promise<void> {
		if (c.type === "hello")
			return this.tell({ type: "ready", window: this.window });
		if (c.type === "open") {
			if (this.attaches) await this.open(c.tab, c.owner);
			return;
		}
		if (c.type === "clear") {
			if (this.clears) await this.engine?.context.clearCookies();
			const answer = { ...c, type: "cleared" as const, ok: this.clears };
			if (this.heldClears)
				return void this.heldClears.push(() => this.tell(answer));
			return this.tell(answer);
		}
		const held = this.tabs.get(c.tab);
		if (!held) return;
		if (c.type === "cdp") return this.cdp(c.tab, held, JSON.parse(c.data));
		if (c.type === "owner") held.owner = c.owner;
		else if (c.type === "close") {
			this.tabs.delete(c.tab);
			this.tell({ type: "detached", tab: c.tab });
			await held.page.close();
		} else if (c.type === "navigate") {
			// A navigation a later one or a close aborts is dropped; any other failure still surfaces.
			const go =
				c.to === "back"
					? held.page.goBack()
					: c.to === "forward"
						? held.page.goForward()
						: c.to === "reload"
							? held.page.reload()
							: held.page.goto(c.to);
			await go.catch((e: unknown) => {
				const head = e instanceof Error ? (e.message.split("\n")[0] ?? "") : "";
				if (!ABORTED_NAVIGATION.test(head)) throw e;
			});
		} else if (c.type === "input") {
			const i = c.input;
			if (i.kind === "click")
				await held.page.mouse.click(i.x, i.y, { clickCount: i.clicks });
			else if (i.kind === "wheel") await held.page.mouse.wheel(i.dx, i.dy);
			else if (i.kind === "key") await held.page.keyboard.press(i.key);
			else await held.page.keyboard.insertText(i.text);
		}
	}

	private async open(tab: string, owner: BrowserOwner): Promise<void> {
		const context = (this.engine as Engine).context;
		const page = await context.newPage();
		await page.setViewportSize(PEER_SIZE);
		const probe = await context.newCDPSession(page);
		const { targetInfo } = await probe.send("Target.getTargetInfo");
		await probe.detach();
		this.tabs.set(tab, {
			page,
			owner,
			targetId: targetInfo.targetId,
			sessions: new Map(),
			browserSessions: new Set(),
			serial: 0,
		});
		page.on("domcontentloaded", () => {
			void page.title().then(
				(title) =>
					this.tell({
						type: "page",
						tab,
						url: page.url(),
						title,
						loading: false,
						guest: { temporary: null, refused: null, login: false },
					}),
				() => {},
			);
		});
		this.tell({ type: "attached", tab });
	}

	// CDP ----------------------------------------------------------------------

	private write(tab: string, message: Record<string, unknown>): void {
		this.tell({ type: "cdp", tab, data: JSON.stringify(message) });
	}

	private session(tab: string, held: PeerTab, id: string): Promise<CDPSession> {
		let session = held.sessions.get(id);
		if (!session) {
			session = (this.engine as Engine).context
				.newCDPSession(held.page)
				.then((cdp) => {
					cdp.on("event", ({ method, params }) =>
						this.write(tab, { method, params, sessionId: id }),
					);
					return cdp;
				});
			held.sessions.set(id, session);
		}
		return session;
	}

	private async cdp(tab: string, held: PeerTab, c: Command): Promise<void> {
		const route = c.sessionId === undefined ? {} : { sessionId: c.sessionId };
		const browser =
			c.sessionId === undefined || held.browserSessions.has(c.sessionId);
		try {
			const result = browser
				? await this.browserCommand(tab, held, c)
				: await this.pageCommand(tab, held, c);
			this.write(tab, { id: c.id, ...route, result: result ?? {} });
		} catch (e) {
			this.write(tab, {
				id: c.id,
				...route,
				error: { code: -32000, message: (e as Error).message },
			});
		}
	}

	private async browserCommand(
		tab: string,
		held: PeerTab,
		c: Command,
	): Promise<unknown> {
		const p = c.params ?? {};
		const info = (targetId: string, type: string) => ({
			targetId,
			type,
			title: "",
			url: type === "page" ? held.page.url() : "",
			attached: true,
			canAccessOpener: false,
			browserContextId: "prismalens",
		});
		switch (c.method) {
			case "Browser.getVersion": {
				const own = await this.session(tab, held, "version");
				return own.send("Browser.getVersion");
			}
			case "Browser.setDownloadBehavior":
			case "Target.setDiscoverTargets":
				return {};
			case "Target.getTargetInfo":
				return { targetInfo: info("browser", "browser") };
			case "Target.setAutoAttach":
				this.write(tab, {
					method: "Target.attachedToTarget",
					params: {
						sessionId: "page",
						targetInfo: info(held.targetId, "page"),
						waitingForDebugger: false,
					},
				});
				return {};
			case "Target.attachToBrowserTarget": {
				const sessionId = `browser-${++held.serial}`;
				held.browserSessions.add(sessionId);
				return { sessionId };
			}
			case "Target.attachToTarget":
				if (p.targetId !== held.targetId) break;
				return { sessionId: `page-${++held.serial}` };
			case "Target.detachFromTarget": {
				const id = String(p.sessionId);
				held.browserSessions.delete(id);
				const session = held.sessions.get(id);
				held.sessions.delete(id);
				await (await session)?.detach();
				return {};
			}
			case "Target.closeTarget":
				if (p.targetId !== held.targetId) break;
				return { success: true };
		}
		throw new Error(`Only this tab's page is available: ${c.method}`);
	}

	private async pageCommand(
		tab: string,
		held: PeerTab,
		c: Command,
	): Promise<unknown> {
		if (c.method === "Target.setAutoAttach") return {};
		if (c.method.startsWith("Target.") || c.method.startsWith("Browser."))
			throw new Error(`Only this tab's page is available: ${c.method}`);
		const input = c.method.startsWith("Input.");
		if (input) this.inputs.push({ tab, method: c.method, owner: held.owner });
		if ((input || NAVIGATES.has(c.method)) && held.owner !== "agent")
			throw new Error("The user has control of this tab.");
		const session = await this.session(tab, held, c.sessionId ?? "page");
		return Reflect.apply(session.send, session, [c.method, c.params]);
	}
}
