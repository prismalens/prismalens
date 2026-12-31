// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * One guest page as a CDP endpoint for the backend's Playwright (#1411): that page and nothing
 * else, over `webContents.debugger`, so no debugging port opens. It also enforces who has
 * control: the person's input stops the agent's here, before the page sees it.
 */

import type {
	BrowserInput,
	BrowserOwner,
} from "@prismalens/wire/config/desktop-browser";
import type { Input, KeyboardInputEvent, WebContents } from "electron";
import type { HostFocus } from "./host-focus.js";

const MAX_MESSAGE = 64 * 1024 * 1024;
const PAGE = "page";
const CONTEXT = "prismalens";
/** The longest a press may keep the app's focus: past it focus goes back, acknowledged or not. */
const FOCUS_GAP_MS = 250;
/** How long after a takeover Playwright may still release what it holds, before the relay does. */
const RELEASE_MS = 100;
/** Keeps a minimised page painting; its pictures are thrown away (#1411). */
const KEEP_PAINTING = {
	format: "jpeg",
	quality: 1,
	maxWidth: 64,
	maxHeight: 64,
	everyNthFrame: 1,
};
const NAVIGATES = new Set([
	"Page.navigate",
	"Page.navigateToHistoryEntry",
	"Page.reload",
]);
const MOUSE: Record<string, string> = {
	mousePressed: "mouseDown",
	mouseReleased: "mouseUp",
	mouseMoved: "mouseMove",
};
const MODIFIERS = [
	[1, "alt"],
	[2, "control"],
	[4, "meta"],
	[8, "shift"],
] as const;
/** The cross-origin frame that holds this document's focus, or null. */
const FOCUSED_FRAME = `(() => { let d = document; for (;;) { const a = d.activeElement;
	if (a?.tagName !== "IFRAME" && a?.tagName !== "FRAME") return null;
	if (!a.contentDocument) return a; d = a.contentDocument; } })()`;

const SELECT_ALL = `(() => { let d = document; for (let a; (a = d.activeElement)?.contentDocument;) d = a.contentDocument;
	d.execCommand("selectAll"); })()`;

type Params = Record<string, unknown>;

interface Command {
	id: number;
	method: string;
	params?: Params;
	sessionId?: string;
}

export interface RelayEvents {
	cdp(data: string): void;
	/** The person took control; the agent's input is already refused. */
	humanInput(): void;
	/** The backend closed the page, or sent or made a message past the limit. */
	close(): void;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One CDP key event as the events Electron sends straight to a page that has no focus. */
export function keyEvents(p: Params): KeyboardInputEvent[] {
	const bits = typeof p.modifiers === "number" ? p.modifiers : 0;
	const modifiers = MODIFIERS.flatMap(([bit, name]) =>
		bits & bit ? [name] : [],
	);
	const keyCode = str(p.key).replace(/^Arrow/, "");
	const chars = [...str(p.text)].map((char) => ({
		type: "char" as const,
		keyCode: char,
		modifiers,
	}));
	if (p.type === "char") return chars;
	if (p.type === "keyUp")
		return keyCode ? [{ type: "keyUp", keyCode, modifiers }] : [];
	return [
		...(keyCode ? [{ type: "rawKeyDown" as const, keyCode, modifiers }] : []),
		...chars,
	];
}

export class CdpRelay {
	private owner: BrowserOwner;
	private inUse = false;
	private disposed = false;
	private announced = false;
	private targetId = "";
	private extra = 0;
	private readonly browserSessions = new Set<string>();
	private readonly pageSessions = new Set([PAGE]);
	/** Cross-origin frames: target id, which is the frame's id, to its session. */
	private readonly frames = new Map<string, string>();
	/** Mouse events the relay sent and the page has not had: anything else is the person's. */
	private readonly sent: {
		type: string;
		x: number;
		y: number;
		agent: boolean;
	}[] = [];
	private readonly held = new Map<string, Params>();
	private order: Promise<void> = Promise.resolve();
	private viewer: { session: string; params: Params } | null = null;
	private casting = false;
	private cast: Promise<unknown> = Promise.resolve();
	/** True while the relay itself sends a key: Electron reports it inside that call. */
	sendingKey = false;
	/** Keys the person typed while an agent's press had the app's focus; never logged. */
	private gap: Input[] | null = null;

	constructor(
		private readonly guest: WebContents,
		private readonly host: HostFocus,
		private readonly out: RelayEvents,
		owner: BrowserOwner,
	) {
		this.owner = owner;
	}

	async start(): Promise<void> {
		const { guest } = this;
		guest.debugger.attach("1.3");
		guest.debugger.on("message", this.onEvent);
		guest.debugger.once("detach", () => {
			if (!this.disposed) this.out.close();
		});
		guest.on("before-mouse-event", this.onMouse);
		guest.on("before-input-event", this.onKey);
		const { targetInfo } = (await guest.debugger.sendCommand(
			"Target.getTargetInfo",
		)) as { targetInfo: { targetId: string } };
		this.targetId = targetInfo.targetId;
	}

	dispose(): void {
		if (this.disposed) return;
		if (this.announced)
			this.write({
				method: "Target.detachedFromTarget",
				params: { sessionId: PAGE, targetId: this.targetId },
			});
		this.disposed = true;
		this.gap = null;
		if (this.guest.isDestroyed()) return;
		this.guest.off("before-mouse-event", this.onMouse);
		this.guest.off("before-input-event", this.onKey);
		this.guest.debugger.off("message", this.onEvent);
		if (this.guest.debugger.isAttached()) this.guest.debugger.detach();
	}

	setOwner(owner: BrowserOwner): void {
		this.owner = owner;
		if (owner === "human") this.releaseLater();
	}

	setInUse(inUse: boolean): void {
		this.inUse = inUse;
		this.paint();
	}

	receive(data: string): void {
		if (this.disposed) return;
		if (data.length > MAX_MESSAGE) {
			this.out.close();
			return;
		}
		let c: Command;
		try {
			c = JSON.parse(data);
		} catch {
			return;
		}
		if (typeof c?.id !== "number" || typeof c.method !== "string") return;
		const route = c.sessionId === undefined ? {} : { sessionId: c.sessionId };
		const browser =
			c.sessionId === undefined || this.browserSessions.has(c.sessionId);
		void (browser ? this.browserCommand(c) : this.pageCommand(c)).then(
			(result) => {
				this.write({ id: c.id, ...route, result: result ?? {} });
				// After the reply: Playwright's page must not appear inside the call that asked.
				if (browser && c.method === "Target.closeTarget") this.out.close();
			},
			(e: unknown) =>
				this.write({
					id: c.id,
					...route,
					error: {
						code: -32000,
						message: e instanceof Error ? e.message : String(e),
					},
				}),
		);
	}

	/** The person's input from a viewer that only sees frames. */
	async input(input: BrowserInput): Promise<void> {
		if (input.kind === "text") return this.text({ text: input.text });
		if (input.kind === "key") {
			const keys = input.key === "+" ? ["+"] : input.key.split("+");
			const key = keys.pop() ?? "";
			const command = process.platform === "darwin" ? "meta" : "control";
			const modifiers = keys.reduce((bits, name) => {
				const held = name === "ControlOrMeta" ? command : name.toLowerCase();
				return bits | (MODIFIERS.find(([, n]) => n === held)?.[0] ?? 0);
			}, 0);
			const text =
				key === "Enter" ? "\r" : key.length === 1 && !modifiers ? key : "";
			await this.key({ type: "keyDown", key, modifiers, text });
			return this.key({ type: "keyUp", key, modifiers });
		}
		const at = { x: input.x, y: input.y };
		await this.mouse({ type: "mouseMoved", button: "none", ...at });
		if (input.kind === "wheel")
			return this.mouse({
				type: "mouseWheel",
				deltaX: input.dx,
				deltaY: input.dy,
				...at,
			});
		for (let clickCount = 1; clickCount <= input.clicks; clickCount++)
			for (const type of ["mousePressed", "mouseReleased"])
				await this.mouse({ type, button: "left", clickCount, ...at });
	}

	// CDP --------------------------------------------------------------------

	private write(message: Params): void {
		if (this.disposed) return;
		const data = JSON.stringify(message);
		if (data.length <= MAX_MESSAGE) {
			this.out.cdp(data);
			return;
		}
		// A dropped event would leave Playwright out of step with the page; a reply only fails its call.
		if (message.id === undefined) {
			this.out.close();
			return;
		}
		const { id, sessionId } = message;
		this.out.cdp(
			JSON.stringify({
				id,
				sessionId,
				error: { code: -32000, message: "The answer is too large." },
			}),
		);
	}

	private cdp(method: string, params: Params = {}, sessionId?: string) {
		return this.guest.debugger.sendCommand(method, params, sessionId);
	}

	private info() {
		return {
			targetId: this.targetId,
			type: "page",
			title: this.guest.getTitle(),
			url: this.guest.getURL(),
			attached: true,
			canAccessOpener: false,
			// Playwright drops a page that names no context.
			browserContextId: CONTEXT,
		};
	}

	private async browserCommand(c: Command): Promise<unknown> {
		const p = c.params ?? {};
		switch (c.method) {
			case "Browser.getVersion":
				return {
					protocolVersion: "1.3",
					product: `Chrome/${process.versions.chrome}`,
					revision: "",
					userAgent: this.guest.getUserAgent(),
					jsVersion: "",
				};
			// The guest's session refuses every download itself.
			case "Browser.setDownloadBehavior":
			case "Target.setDiscoverTargets":
				return {};
			case "Target.getTargetInfo":
				return {
					targetInfo: {
						targetId: "browser",
						type: "browser",
						title: "",
						url: "",
						attached: true,
						canAccessOpener: false,
					},
				};
			case "Target.setAutoAttach":
				if (!this.announced) {
					this.announced = true;
					this.write({
						method: "Target.attachedToTarget",
						params: {
							sessionId: PAGE,
							targetInfo: this.info(),
							waitingForDebugger: false,
						},
					});
				}
				return {};
			case "Target.attachToBrowserTarget": {
				const sessionId = `browser-${++this.extra}`;
				this.browserSessions.add(sessionId);
				return { sessionId };
			}
			case "Target.attachToTarget": {
				if (p.targetId !== this.targetId) break;
				const sessionId = `page-${++this.extra}`;
				this.pageSessions.add(sessionId);
				return { sessionId };
			}
			case "Target.detachFromTarget": {
				const sessionId = str(p.sessionId);
				this.browserSessions.delete(sessionId);
				if (sessionId !== PAGE) this.pageSessions.delete(sessionId);
				if (this.viewer?.session === sessionId) this.view(null);
				return {};
			}
			case "Target.closeTarget":
				if (p.targetId !== this.targetId) break;
				return { success: true };
		}
		throw new Error(`Only this tab's page is available: ${c.method}`);
	}

	private async pageCommand(c: Command): Promise<unknown> {
		const p = c.params ?? {};
		const session = c.sessionId ?? PAGE;
		const own = this.pageSessions.has(session);
		if (!own && ![...this.frames.values()].includes(session))
			throw new Error("No such session.");
		const child = own ? undefined : session;
		if (c.method.startsWith("Browser."))
			throw new Error(`Only this tab's page is available: ${c.method}`);
		if (c.method.startsWith("Target.") && c.method !== "Target.setAutoAttach") {
			// A frame's own session ends with Playwright's use of it; no other target is reachable.
			if (
				c.method !== "Target.detachFromTarget" ||
				![...this.frames.values()].includes(str(p.sessionId))
			)
				throw new Error(`Only this tab's page is available: ${c.method}`);
		}
		if (c.method.startsWith("Input."))
			return this.agentInput(c.method, p, child);
		if (NAVIGATES.has(c.method)) this.requireAgent();
		if (own && c.method === "Page.startScreencast")
			return this.view({ session, params: p });
		if (own && c.method === "Page.stopScreencast")
			return this.viewer?.session === session ? this.view(null) : {};
		return this.cdp(c.method, p, child);
	}

	private readonly onEvent = (
		_e: unknown,
		method: string,
		params: Params,
		sessionId?: string,
	) => {
		if (method === "Target.attachedToTarget") {
			const info = params.targetInfo as { targetId: string };
			this.frames.set(info.targetId, str(params.sessionId));
		} else if (method === "Target.detachedFromTarget") {
			for (const [id, s] of this.frames)
				if (s === params.sessionId) this.frames.delete(id);
		} else if (method === "Page.screencastFrame" && !sessionId) {
			if (this.viewer)
				return this.write({ method, params, sessionId: this.viewer.session });
			void this.cdp("Page.screencastFrameAck", {
				sessionId: params.sessionId,
			}).catch(() => {});
			return;
		}
		this.write({ method, params, sessionId: sessionId || PAGE });
	};

	// Painting ---------------------------------------------------------------

	private view(viewer: CdpRelay["viewer"]): Promise<unknown> {
		this.viewer = viewer;
		return this.paint();
	}

	/** The viewer's screencast, else a tiny one while an agent uses the tab, else none. */
	private paint(): Promise<unknown> {
		const run = async () => {
			if (this.disposed) return {};
			const want =
				this.viewer?.params ?? (this.inUse ? KEEP_PAINTING : undefined);
			if (this.casting) await this.cdp("Page.stopScreencast");
			this.casting = !!want;
			return want ? this.cdp("Page.startScreencast", want) : {};
		};
		const next = this.cast.then(run, run);
		this.cast = next.catch(() => {});
		return next;
	}

	// Input ------------------------------------------------------------------

	private requireAgent(): void {
		if (this.owner !== "agent")
			throw new Error("The user has control of this tab.");
	}

	/**
	 * Input in the order it was asked for: Playwright sends a press and its release together, so
	 * the next one waits until this one is sent (`sent`), not until the page answered it.
	 */
	private inTurn(send: (sent: () => void) => Promise<unknown>): Promise<void> {
		const before = this.order;
		let sent = () => {};
		this.order = new Promise((resolve) => {
			sent = resolve;
		});
		return before
			.then(() => send(sent))
			.finally(sent)
			.then(() => {});
	}

	private agentInput(
		method: string,
		p: Params,
		child?: string,
	): Promise<unknown> {
		const admit = () => {
			const up = p.type === "mouseReleased" || p.type === "keyUp";
			const id =
				method === "Input.dispatchKeyEvent" ? str(p.key) : str(p.button);
			if (!up || !this.held.has(id)) this.requireAgent();
			if (up) this.held.delete(id);
			else if (/^(mousePressed|keyDown|rawKeyDown)$/.test(str(p.type)))
				this.held.set(id, { method, ...p });
		};
		if (child === undefined) {
			if (method === "Input.dispatchMouseEvent") return this.mouse(p, admit);
			if (method === "Input.dispatchKeyEvent") return this.key(p, admit);
			if (method === "Input.insertText") return this.text(p, admit);
		}
		return this.inTurn((sent) => {
			admit();
			const done = this.cdp(method, p, child);
			sent();
			return done;
		});
	}

	/** `admit` throws when the agent may not send this now; the person's own input has none. */
	private mouse(p: Params, admit?: () => void): Promise<void> {
		const type = MOUSE[str(p.type)];
		return this.inTurn(async (sent) => {
			const send = () => {
				admit?.();
				const mark = type && {
					type,
					x: Number(p.x),
					y: Number(p.y),
					agent: !!admit,
				};
				if (mark) this.sent.push(mark);
				const done = this.cdp("Input.dispatchMouseEvent", p).finally(() => {
					const i = mark ? this.sent.indexOf(mark) : -1;
					if (i >= 0) this.sent.splice(i, 1);
				});
				sent();
				return done;
			};
			if (type !== "mouseDown" || this.guest.focusedFrame || this.gap)
				return send();
			// Chromium gives a pressed guest the app's focus. Give it back at once, and replay what the
			// person typed meanwhile only once their field has it again: a key never goes to the page.
			const gap: Input[] = [];
			this.gap = gap;
			const stop = this.host.hold((key) => gap.push(key));
			let timer: NodeJS.Timeout | undefined;
			try {
				await this.host.save();
				const pressed = send();
				await Promise.race([
					pressed,
					new Promise((r) => {
						timer = setTimeout(r, FOCUS_GAP_MS);
					}),
				]);
				return pressed;
			} finally {
				clearTimeout(timer);
				// A click in the page meanwhile ends the gap: the person wants the focus there.
				const back = this.gap === gap && (await this.host.restore());
				stop();
				const keep = back && this.gap === gap;
				this.gap = null;
				if (keep) for (const key of gap) this.host.replay(key);
			}
		});
	}

	private key(p: Params, admit?: () => void): Promise<void> {
		return this.inTurn(async (sent) => {
			const focused = !!this.guest.focusedFrame && !this.gap;
			// CDP keys follow the window's focus, which would type into the app.
			const frame = focused ? undefined : await this.focusedSession();
			admit?.();
			if (focused || frame) {
				const done = this.cdp("Input.dispatchKeyEvent", p, frame);
				sent();
				return done;
			}
			this.sendingKey = true;
			try {
				for (const event of keyEvents(p)) this.guest.sendInputEvent(event);
			} finally {
				this.sendingKey = false;
			}
			// macOS runs editing keys as commands, which a sent key does not carry, and
			// `webContents.selectAll()` does nothing in a page without focus.
			const commands = Array.isArray(p.commands) ? p.commands : [];
			if (commands.includes("selectAll"))
				await this.cdp("Runtime.evaluate", { expression: SELECT_ALL });
		});
	}

	private text(p: Params, admit?: () => void): Promise<void> {
		return this.inTurn(async () => {
			const focused = !!this.guest.focusedFrame && !this.gap;
			const frame = focused ? undefined : await this.focusedSession();
			admit?.();
			if (focused || frame) return this.cdp("Input.insertText", p, frame);
			return this.guest.insertText(str(p.text));
		});
	}

	/** The session of the cross-origin frame that has the page's focus, if one does. */
	private async focusedSession(): Promise<string | undefined> {
		let session: string | undefined;
		for (let depth = 0; this.frames.size && depth < 8; depth++) {
			const { result } = (await this.cdp(
				"Runtime.evaluate",
				{ expression: FOCUSED_FRAME },
				session,
			)) as { result: { objectId?: string } };
			if (!result.objectId) break;
			const { node } = (await this.cdp(
				"DOM.describeNode",
				{ objectId: result.objectId },
				session,
			)) as { node: { frameId?: string } };
			const inner = node.frameId && this.frames.get(node.frameId);
			if (!inner) break;
			session = inner;
		}
		return session;
	}

	private takeover(): void {
		if (this.owner !== "agent") return;
		this.owner = "human";
		this.gap = null;
		this.releaseLater();
		this.out.humanInput();
	}

	/** An aborted Playwright call may never send its release, and the page would keep the button down. */
	private releaseLater(): void {
		if (!this.held.size) return;
		setTimeout(() => {
			if (this.disposed || this.owner !== "human") return;
			for (const [id, { method, ...p }] of [...this.held]) {
				this.held.delete(id);
				void (
					method === "Input.dispatchKeyEvent"
						? this.key({ ...p, type: "keyUp", text: "" })
						: this.mouse({ ...p, type: "mouseReleased" })
				).catch(() => {});
			}
		}, RELEASE_MS);
	}

	private readonly onMouse = (
		event: { preventDefault(): void },
		mouse: { type: string; x: number; y: number },
	) => {
		let i = this.sent.findIndex(
			(s) => s.type === mouse.type && s.x === mouse.x && s.y === mouse.y,
		);
		// A cross-origin frame reports its own coordinates. If this one was the person's after all,
		// the agent's arrives unmatched and takes control just the same.
		if (i < 0 && this.frames.size)
			i = this.sent.findIndex((s) => s.type === mouse.type);
		if (i < 0) {
			if (mouse.type !== "mouseDown") return;
			// The person's click wants the focus in the page, also once they already hold control.
			this.gap = null;
			this.takeover();
			return;
		}
		// Sent before the takeover, not yet in the page. A release still goes through.
		const [own] = this.sent.splice(i, 1);
		if (own?.agent && this.owner === "human" && mouse.type !== "mouseUp")
			event.preventDefault();
	};

	private readonly onKey = (
		event: { preventDefault(): void },
		input: Input,
	) => {
		if (this.sendingKey) return;
		if (this.gap) {
			event.preventDefault();
			this.gap.push(input);
			return;
		}
		if (input.type === "keyDown") this.takeover();
	};
}
