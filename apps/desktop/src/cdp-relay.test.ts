// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import type { BrowserOwner } from "@prismalens/wire/config/desktop-browser";
import type { Input, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CdpRelay } from "./cdp-relay.js";
import type { HostFocus } from "./host-focus.js";

const TARGET = "guest-target";
const MAX_MESSAGE = 64 * 1024 * 1024;
const HELD = "The user has control of this tab.";
const ONLY = "Only this tab's page is available: ";

type Reply = {
	id: number;
	result?: unknown;
	error?: { code: number; message: string };
};

/** A guest page whose debugger and native input write into one ordered log. */
async function open(owner: BrowserOwner = "agent") {
	const log: string[] = [];
	const replies = new Map<number, (reply: Reply) => void>();
	const prevented = vi.fn();
	const pending: Array<() => void> = [];
	const page = { holdPresses: false };
	const guestEvents = new EventEmitter();
	const debuggerEvents = new EventEmitter();
	const event = { preventDefault: prevented };
	const mouseEvent = (type: string, x: number, y: number) =>
		guestEvents.emit("before-mouse-event", event, { type, x, y });
	const keyEvent = (input: Partial<Input>) =>
		guestEvents.emit("before-input-event", event, input);
	const debug = Object.assign(debuggerEvents, {
		attach: () => {},
		detach: () => {},
		isAttached: () => true,
		sendCommand: (method: string, params: Record<string, unknown> = {}) => {
			if (method === "Target.getTargetInfo")
				return Promise.resolve({ targetInfo: { targetId: TARGET } });
			log.push(
				method.startsWith("Input.")
					? `${method} ${params.type ?? params.text}`
					: method === "Runtime.evaluate"
						? `${method} ${params.expression}`
						: method,
			);
			// Electron reports debugger mouse input to the guest before the call resolves.
			if (method === "Input.dispatchMouseEvent") {
				const type = {
					mousePressed: "mouseDown",
					mouseReleased: "mouseUp",
					mouseMoved: "mouseMove",
				}[String(params.type)] as string;
				mouseEvent(type, Number(params.x), Number(params.y));
				if (page.holdPresses && type === "mouseDown")
					return new Promise<void>((resolve) => pending.push(resolve));
			}
			return Promise.resolve({});
		},
	});
	const guest = Object.assign(guestEvents, {
		debugger: debug,
		focusedFrame: null,
		isDestroyed: () => false,
		getTitle: () => "Fixture",
		getURL: () => "http://fixture.test/",
		getUserAgent: () => "fixture-agent",
		selectAll: () => log.push("selectAll"),
		insertText: async (text: string) => {
			log.push(`insertText ${text}`);
		},
		// Electron reports a sent key to the guest inside this call.
		sendInputEvent: (e: { type: string; keyCode: string }) => {
			log.push(`key ${e.type} ${e.keyCode}`);
			keyEvent({ type: e.type === "keyUp" ? "keyUp" : "keyDown" });
		},
	});
	/** The relay's taker for keys on their way to the app page, while it holds them. */
	const app: { take: ((key: Input) => void) | null } = { take: null };
	const host = {
		hold: vi.fn((take: (key: Input) => void) => {
			app.take = take;
			return () => {
				app.take = null;
			};
		}),
		save: vi.fn(async () => {}),
		restore: vi.fn(async () => true),
		replay: vi.fn(),
	};
	const out = {
		cdp: vi.fn((data: string) => {
			const message = JSON.parse(data);
			if (message.id === undefined) return;
			log.push(`reply ${message.id}`);
			replies.get(message.id)?.(message);
		}),
		humanInput: vi.fn(() => {
			log.push("humanInput");
		}),
		close: vi.fn(() => {
			log.push("close");
		}),
	};
	const relay = new CdpRelay(
		guest as unknown as WebContents,
		host satisfies HostFocus,
		out,
		owner,
	);
	await relay.start();
	let id = 0;
	const ask = (
		method: string,
		params: Record<string, unknown> = {},
		sessionId: string | undefined = "page",
	) => {
		const n = ++id;
		const reply = new Promise<Reply>((resolve) => replies.set(n, resolve));
		relay.receive(JSON.stringify({ id: n, method, params, sessionId }));
		return reply;
	};
	/** A command on the browser connection, which names no session. */
	const askBrowser = (
		method: string,
		params: Record<string, unknown> = {},
	) => {
		const n = ++id;
		const reply = new Promise<Reply>((resolve) => replies.set(n, resolve));
		relay.receive(JSON.stringify({ id: n, method, params }));
		return reply;
	};
	const sent = () => log.filter((line) => !line.startsWith("reply "));
	return {
		relay,
		host,
		out,
		log,
		sent,
		ask,
		askBrowser,
		mouseEvent,
		keyEvent,
		prevented,
		pending,
		page,
		app,
		debuggerEvents,
	};
}

const press = { type: "mousePressed", button: "left", x: 10, y: 20 };
const release = { type: "mouseReleased", button: "left", x: 10, y: 20 };
const refused = (id: number) => ({
	id,
	sessionId: "page",
	error: { code: -32000, message: HELD },
});

afterEach(() => {
	vi.useRealTimers();
});

describe("one page only", () => {
	it("attaches to its own target and answers attaching to another with an error", async () => {
		const { askBrowser, ask } = await open();
		expect(
			await askBrowser("Target.attachToTarget", { targetId: TARGET }),
		).toEqual({ id: 1, result: { sessionId: "page-1" } });
		expect(
			await askBrowser("Target.attachToTarget", { targetId: "other" }),
		).toEqual({
			id: 2,
			error: { code: -32000, message: `${ONLY}Target.attachToTarget` },
		});
		expect(
			await ask("Target.attachToTarget", { targetId: "other" }),
		).toEqual({
			id: 3,
			sessionId: "page",
			error: { code: -32000, message: `${ONLY}Target.attachToTarget` },
		});
	});

	it("answers browser-wide commands itself, forwarding none to the page", async () => {
		const { askBrowser, sent, out } = await open();
		const answers = [
			await askBrowser("Browser.getVersion"),
			await askBrowser("Browser.setDownloadBehavior", { behavior: "allow" }),
			await askBrowser("Target.setDiscoverTargets", { discover: true }),
			await askBrowser("Target.setAutoAttach", { autoAttach: true }),
			await askBrowser("Storage.getCookies"),
		];
		expect(answers).toEqual([
			{
				id: 1,
				result: {
					protocolVersion: "1.3",
					product: `Chrome/${process.versions.chrome}`,
					revision: "",
					userAgent: "fixture-agent",
					jsVersion: "",
				},
			},
			{ id: 2, result: {} },
			{ id: 3, result: {} },
			{ id: 4, result: {} },
			{
				id: 5,
				error: { code: -32000, message: `${ONLY}Storage.getCookies` },
			},
		]);
		expect(JSON.parse(out.cdp.mock.calls[3]?.[0] as string)).toEqual({
			method: "Target.attachedToTarget",
			params: {
				sessionId: "page",
				targetInfo: {
					targetId: TARGET,
					type: "page",
					title: "Fixture",
					url: "http://fixture.test/",
					attached: true,
					canAccessOpener: false,
					browserContextId: "prismalens",
				},
				waitingForDebugger: false,
			},
		});
		expect(sent()).toEqual([]);
	});

	it("closes the tab on Target.closeTarget of its own page, after replying", async () => {
		const { askBrowser, out, log } = await open();
		expect(
			await askBrowser("Target.closeTarget", { targetId: "other" }),
		).toEqual({
			id: 1,
			error: { code: -32000, message: `${ONLY}Target.closeTarget` },
		});
		expect(out.close).not.toHaveBeenCalled();
		expect(
			await askBrowser("Target.closeTarget", { targetId: TARGET }),
		).toEqual({ id: 2, result: { success: true } });
		await vi.waitFor(() => expect(out.close).toHaveBeenCalledTimes(1));
		expect(log).toEqual(["reply 1", "reply 2", "close"]);
	});
});

describe("while the person has control", () => {
	it.each([
		["Input.dispatchMouseEvent", press],
		["Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" }],
		["Input.insertText", { text: "typed" }],
		["Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [] }],
		["Page.navigate", { url: "http://fixture.test/next" }],
		["Page.navigateToHistoryEntry", { entryId: 1 }],
		["Page.reload", {}],
	])("refuses the agent's %s", async (method, params) => {
		const { ask, sent } = await open("human");
		expect(await ask(method, params)).toEqual(refused(1));
		expect(sent()).toEqual([]);
	});

	it("lets through only the release of the mouse button and key the relay pressed, once each", async () => {
		vi.useFakeTimers();
		const { relay, ask, sent } = await open();
		await ask("Input.dispatchMouseEvent", press);
		await ask("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift" });
		relay.setOwner("human");
		const answers = [
			await ask("Input.dispatchMouseEvent", { ...release, button: "right" }),
			await ask("Input.dispatchKeyEvent", { type: "keyUp", key: "a" }),
			await ask("Input.dispatchMouseEvent", release),
			await ask("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift" }),
			await ask("Input.dispatchMouseEvent", release),
			await ask("Input.dispatchKeyEvent", { type: "keyUp", key: "Shift" }),
		];
		expect(answers).toEqual([
			refused(3),
			refused(4),
			{ id: 5, sessionId: "page", result: {} },
			{ id: 6, sessionId: "page", result: {} },
			refused(7),
			refused(8),
		]);
		expect(sent()).toEqual([
			"Input.dispatchMouseEvent mousePressed",
			"key rawKeyDown Shift",
			"Input.dispatchMouseEvent mouseReleased",
			"key keyUp Shift",
		]);
	});

	it("releases what the agent left pressed, when its release never comes", async () => {
		vi.useFakeTimers();
		const { relay, ask, sent } = await open();
		await ask("Input.dispatchMouseEvent", press);
		await ask("Input.dispatchKeyEvent", { type: "keyDown", key: "Shift" });
		relay.setOwner("human");
		await vi.advanceTimersByTimeAsync(100);
		expect(sent()).toEqual([
			"Input.dispatchMouseEvent mousePressed",
			"key rawKeyDown Shift",
			"Input.dispatchMouseEvent mouseReleased",
			"key keyUp Shift",
		]);
	});
});

describe("telling the person from the agent", () => {
	it.each([
		["click", "mouse"],
		["key press", "key"],
	])("flips control once on the person's %s, reporting it before anything else is forwarded", async (_name, kind) => {
		const { ask, sent, out, mouseEvent, keyEvent } = await open();
		const person = () =>
			kind === "mouse"
				? mouseEvent("mouseDown", 5, 5)
				: keyEvent({ type: "keyDown", key: "x" });
		person();
		expect(sent()).toEqual(["humanInput"]);
		person();
		expect(out.humanInput).toHaveBeenCalledTimes(1);
		expect(await ask("Input.insertText", { text: "late" })).toEqual(
			refused(1),
		);
		expect(sent()).toEqual(["humanInput"]);
	});

	it("does not take the agent's own click or typing for the person's", async () => {
		const { ask, sent, out, prevented } = await open();
		await ask("Input.dispatchMouseEvent", press);
		await ask("Input.dispatchMouseEvent", release);
		await ask("Input.dispatchKeyEvent", {
			type: "keyDown",
			key: "a",
			text: "a",
		});
		expect(sent()).toEqual([
			"Input.dispatchMouseEvent mousePressed",
			"Input.dispatchMouseEvent mouseReleased",
			"key rawKeyDown a",
			"key char a",
		]);
		expect(out.humanInput).not.toHaveBeenCalled();
		expect(prevented).not.toHaveBeenCalled();
	});

	it("sends a pipelined move, press and release to the page in that order", async () => {
		const { ask, sent, host } = await open();
		let saved = () => {};
		host.save.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					saved = resolve;
				}),
		);
		const replies = [
			ask("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				button: "none",
				x: 10,
				y: 20,
			}),
			ask("Input.dispatchMouseEvent", press),
			ask("Input.dispatchMouseEvent", release),
		];
		// The press waits on the app's focus; the release must wait behind it.
		await vi.waitFor(() => expect(host.save).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setImmediate(resolve));
		saved();
		await Promise.all(replies);
		expect(sent()).toEqual([
			"Input.dispatchMouseEvent mouseMoved",
			"Input.dispatchMouseEvent mousePressed",
			"Input.dispatchMouseEvent mouseReleased",
		]);
	});
});

describe("keys the person types while an agent's press has the focus", () => {
	const key = (name: string) => ({ type: "keyDown", key: name }) as Input;
	/** An agent's press the page has not answered, so the gap stays open. */
	const pressing = async (back: boolean) => {
		const relay = await open();
		relay.page.holdPresses = true;
		relay.host.restore.mockResolvedValue(back);
		const reply = relay.ask("Input.dispatchMouseEvent", press);
		await vi.waitFor(() => expect(relay.pending).toHaveLength(1));
		const release = async () => {
			relay.pending[0]?.();
			await reply;
		};
		return { ...relay, release };
	};

	it.each([
		{ back: true, does: "replayed to the app's field" },
		{ back: false, does: "dropped when focus can't be restored" },
	])("typed into the guest are held from the page and $does", async ({ back }) => {
		const { sent, host, out, keyEvent, prevented, release } =
			await pressing(back);
		keyEvent(key("s"));
		await release();
		expect(prevented).toHaveBeenCalledTimes(1);
		expect(out.humanInput).not.toHaveBeenCalled();
		expect(sent()).toEqual(["Input.dispatchMouseEvent mousePressed"]);
		expect(host.replay.mock.calls).toEqual(back ? [[key("s")]] : []);
	});

	it.each([
		{ back: true, does: "replayed once focus is restored" },
		{ back: false, does: "dropped when focus can't be restored" },
	])("on their way to the app page are $does", async ({ back }) => {
		const { host, app, release } = await pressing(back);
		app.take?.(key("a"));
		expect(host.replay).not.toHaveBeenCalled();
		await release();
		expect(host.replay.mock.calls).toEqual(back ? [[key("a")]] : []);
		expect(app.take).toBeNull();
	});

	it("end when the person clicks the page: focus stays there, so later keys reach it", async () => {
		const { host, app, mouseEvent, keyEvent, prevented, release, out } =
			await pressing(true);
		app.take?.(key("a"));
		mouseEvent("mouseDown", 300, 400);
		keyEvent(key("b"));
		await release();
		expect(out.humanInput).toHaveBeenCalledTimes(1);
		expect(prevented).not.toHaveBeenCalled();
		expect(host.restore).not.toHaveBeenCalled();
		expect(host.replay).not.toHaveBeenCalled();
		expect(app.take).toBeNull();
	});

	it("end when the person clicks the page after Take control: later keys reach the page", async () => {
		const { relay, host, mouseEvent, keyEvent, prevented, release } =
			await pressing(true);
		relay.setOwner("human");
		mouseEvent("mouseDown", 300, 400);
		keyEvent(key("b"));
		await release();
		expect(prevented).not.toHaveBeenCalled();
		expect(host.restore).not.toHaveBeenCalled();
		expect(host.replay).not.toHaveBeenCalled();
	});

	it("from the app page and the guest replay in the order they were typed", async () => {
		const { host, app, keyEvent, release } = await pressing(true);
		app.take?.(key("a"));
		keyEvent(key("b"));
		app.take?.(key("c"));
		keyEvent(key("d"));
		await release();
		expect(host.replay.mock.calls).toEqual([
			[key("a")],
			[key("b")],
			[key("c")],
			[key("d")],
		]);
	});
});

it("sends select-all to a page without focus as script that runs execCommand, after the key", async () => {
	const { ask, sent } = await open();
	await ask("Input.dispatchKeyEvent", {
		type: "keyDown",
		key: "a",
		modifiers: 4,
		commands: ["selectAll"],
	});
	const [key, script] = sent();
	expect(key).toBe("key rawKeyDown a");
	expect(script).toContain('d.execCommand("selectAll")');
});

describe("messages past 64 MiB", () => {
	const command = (length: number) => {
		const empty = JSON.stringify({
			id: 1,
			method: "Page.enable",
			params: { pad: "" },
			sessionId: "page",
		});
		return empty.replace('""', `"${"x".repeat(length - empty.length)}"`);
	};

	it("close the tab unread when the backend sends one", async () => {
		const atLimit = await open();
		atLimit.relay.receive(command(MAX_MESSAGE));
		await vi.waitFor(() => expect(atLimit.log).toContain("reply 1"));
		expect(atLimit.out.close).not.toHaveBeenCalled();

		const over = await open();
		over.relay.receive(command(MAX_MESSAGE + 1));
		expect(over.log).toEqual(["close"]);
	});

	it("close the tab when a page event makes one", async () => {
		const { debuggerEvents, out, log } = await open();
		debuggerEvents.emit("message", {}, "Runtime.consoleAPICalled", {
			text: "x".repeat(MAX_MESSAGE),
		});
		expect(log).toEqual(["close"]);
		expect(out.cdp).not.toHaveBeenCalled();
	});
});
