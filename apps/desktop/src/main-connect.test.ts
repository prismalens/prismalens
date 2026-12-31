// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { deviceCookieName } from "prismalens/host/auth/device-cookie";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	const state = {
		calls: [] as string[],
		packaged: true,
		paths: new Map<string, string>(),
		userDataDefault: "",
		readyHandlers: [] as Array<() => void>,
		resolveReady: (() => {}) as () => void,
		command: null as null | ((command: { id: number; op: "connect"; link: string }) => Promise<unknown>),
		dialogs: [] as Electron.MessageBoxOptions[],
		appOn: new Map<string, Array<(...args: unknown[]) => void>>(),
		/** True when the boot runs through to the main window, not held at the splash. */
		boots: false,
		windows: [] as Array<{
			options: { webPreferences?: Record<string, unknown> };
			loads: string[];
			sent: unknown[][];
			/** What `webContents.isCrashed()` answers. */
			crashed: boolean;
		}>,
		emitted: [] as Array<{ kind: string }>,
		flush: (() => Promise.resolve()) as () => Promise<void>,
		flushes: 0,
		/** True when the boot pairs through the real redemption, not a ready-made token. */
		realPairing: false,
		/** What the app's own session was asked to store. */
		cookieSets: [] as Array<Record<string, unknown>>,
		/** An `/api/*` answer the boot's fetch stub tries first; undefined falls through. */
		answer: undefined as undefined | ((url: URL, init?: RequestInit) => Response | undefined),
		/** What main tells the window-hiding rule about quitting. */
		quitting: null as null | (() => boolean),
	};
	return state;
});

vi.mock("./browser-guest.js", async (original) => {
	const real = await original<typeof import("./browser-guest.js")>();
	return {
		...real,
		hideWhileInUse: (...[window, quitting]: Parameters<typeof real.hideWhileInUse>) => {
			h.quitting = quitting;
			real.hideWhileInUse(window, quitting);
		},
	};
});
vi.mock("./browser-session.js", async (original) => ({
	...(await original<Record<string, unknown>>()),
	// Runs before `ready` in main; the real one takes the profile lock and moves sessionData.
	prepareBrowserSession: () => {
		h.calls.push("prepareBrowserSession");
	},
	// Main hands this session to attachBrowser, which configures it once; no guest is emulated.
	browserSession: () => ({
		session: new Proxy({}, { get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : () => {}) }),
		temporary: null,
	}),
	flushBrowserSession: () => {
		h.flushes++;
		return h.flush();
	},
}));
vi.mock("./session.js", async (original) => {
	const real = await original<typeof import("./session.js")>();
	return {
		...real,
		// A booting test starts already paired; the redemption test pairs for real.
		operatorToken: (deps: Parameters<typeof real.operatorToken>[0]) =>
			h.boots && !h.realPairing
				? Promise.resolve("device-token")
				: real.operatorToken(deps),
		claimTerminalKeyInBackground: async () => {},
	};
});

vi.mock("electron", () => {
	/** Any property or call answers with another of these, and never looks like a promise. */
	const deep = (base: object = {}): any => {
		const seen = new Map<PropertyKey, unknown>();
		return new Proxy(function Mock() {}, {
			get: (_target, key) => {
				if (key in base) return Reflect.get(base, key);
				if (key === "then" || typeof key === "symbol") return undefined;
				if (!seen.has(key)) seen.set(key, deep());
				return seen.get(key);
			},
			set: (_target, key, value) => Reflect.set(base, key, value),
			apply: () => deep(),
			construct: () => deep(),
		});
	};
	const makeWindow = (options: { webPreferences?: Record<string, unknown> }) => {
		const events = new EventEmitter();
		const record = { options, loads: [] as string[], sent: [] as unknown[][], crashed: false };
		h.windows.push(record);
		const webContents = deep({
			on: events.on.bind(events),
			once: events.once.bind(events),
			getURL: () => record.loads.at(-1) ?? "",
			isLoading: () => false,
			isLoadingMainFrame: () => false,
			isDestroyed: () => false,
			isCrashed: () => record.crashed,
			send: (...args: unknown[]) => record.sent.push(args),
		});
		return deep({
			webContents,
			isMinimized: () => false,
			isFocused: () => false,
			isDestroyed: () => false,
			loadURL: (url: string) => {
				record.loads.push(url);
				queueMicrotask(() => {
					events.emit("did-navigate", {}, url);
					events.emit("did-finish-load");
				});
				return Promise.resolve();
			},
		});
	};
	const BrowserWindow = function BrowserWindow(options: {
		webPreferences?: Record<string, unknown>;
	}) {
		return makeWindow(options);
	};
	BrowserWindow.getAllWindows = () => [];
	const userAgent = "Mozilla/5.0 Chrome/140.0.0.0 Electron/45.6.1 Safari/537.36";
	const defaultSession = deep({
		getUserAgent: () => userAgent,
		fetch: async () => new Response(null, { status: 404 }),
		cookies: deep({
			get: async () => [],
			set: async (cookie: Record<string, unknown>) => {
				h.cookieSets.push(cookie);
			},
		}),
	});
	const fallback = (base: Record<string | symbol, unknown>) =>
		new Proxy(base, {
			get: (target, key) => {
				if (key in target) return target[key];
				if (key === "then" || typeof key === "symbol") return undefined;
				return vi.fn();
			},
		});
	const app = deep({
		get isPackaged() {
			return h.packaged;
		},
		getPath: (name: string) =>
			h.paths.get(name) ??
			(name === "home"
				? homedir()
				: path.join(h.userDataDefault, `default-${name}`)),
		setPath: (name: string, value: string) => {
			h.calls.push(`setPath:${name}:${value}`);
			h.paths.set(name, value);
		},
		requestSingleInstanceLock: () => {
			h.calls.push("requestSingleInstanceLock");
			return true;
		},
		whenReady: () => {
			h.calls.push("whenReady");
			return new Promise<void>((resolve) => {
				h.resolveReady = resolve;
			});
		},
		on: (event: string, cb: () => void) => {
			h.appOn.set(event, [...(h.appOn.get(event) ?? []), cb]);
			if (event === "ready") h.readyHandlers.push(cb);
		},
		userAgentFallback: userAgent,
		getName: () => "PrismaLens",
		getLoginItemSettings: () => ({ openAtLogin: false }),
		once: (event: string, cb: () => void) => {
			if (event === "before-quit") cleanups.unshift(cb);
			if (event === "ready") h.readyHandlers.push(cb);
		},
		relaunch: () => {
			h.calls.push("relaunch");
		},
		quit: () => {
			h.calls.push("quit");
		},
		exit: (code: number) => {
			h.calls.push(`exit:${code}`);
		},
		getVersion: () => "0.0.0-test",
	});
	const dialog = fallback({
		showMessageBox: async (options: Electron.MessageBoxOptions) => {
			h.dialogs.push(options);
			h.calls.push(`showMessageBox:${options.buttons?.join("|")}`);
			return { response: 0 };
		},
		showErrorBox: (title: string, content: string) => {
			h.calls.push(`showErrorBox:${title}|${content}`);
		},
	});
	return {
		app,
		dialog,
		ipcMain: deep(),
		clipboard: deep(),
		Menu: deep(),
		nativeImage: deep(),
		nativeTheme: deep(),
		powerMonitor: Object.assign(new EventEmitter(), {
			isOnBatteryPower: () => false,
		}),
		powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
		protocol: deep(),
		screen: deep(),
		session: deep({
			defaultSession,
			fromPath: () => deep(),
			fromPartition: () => deep(),
		}),
		shell: deep(),
		BrowserWindow,
		Notification: deep({ isSupported: () => true }),
		Tray: deep(),
	};
});
// Only the pairing command is answered; every other child process is the real one.
vi.mock("node:child_process", async (original) => {
	const real = await original<typeof import("node:child_process")>();
	return {
		...real,
		execFile: ((command: string, args: string[], ...rest: unknown[]) => {
			if (!h.realPairing || !args.includes("pair"))
				return (real.execFile as (...a: unknown[]) => unknown)(command, args, ...rest);
			const done = rest.at(-1) as (e: null, out: string) => void;
			done(null, `http://127.0.0.1:4321/pair#operator-link`);
			return undefined;
		}) as typeof real.execFile,
	};
});
vi.mock("electron-context-menu", () => ({ default: vi.fn() }));
vi.mock("electron-window-state", () => ({
	default: vi.fn(() => ({ manage: vi.fn(), x: 0, y: 0, width: 1, height: 1 })),
}));
vi.mock("./smoke-control.js", () => ({
	startSmokeControl: (_dir: string, command: typeof h.command) => {
		h.command = command;
		if (!h.boots) return null;
		return {
			emit: (event: { kind: string }) => h.emitted.push(event),
			ask: async () => 0,
		};
	},
}));
vi.mock("./splash.js", async (original) => ({
	...(await original<typeof import("./splash.js")>()),
	startWithSplash: async (o: {
		boot: () => Promise<void>;
		openMain: (done: () => void) => void;
	}) => {
		if (!h.boots) return new Promise(() => {});
		await o.boot();
		o.openMain(() => {});
	},
}));

it("says the link may be used up and saves no connection or relaunch when redemption fails", async () => {
	const scratch = mkdtempSync(path.join(tmpdir(), "pl-connect-"));
	const previous = { ...process.env };
	const resources = (process as { resourcesPath?: string }).resourcesPath;
	h.paths = new Map();
	h.userDataDefault = path.join(scratch, "default");
	h.readyHandlers = [];
	h.calls = [];
	h.dialogs = [];
	h.command = null;
	h.packaged = true;
	process.env.PRISMALENS_HOME = path.join(scratch, "home");
	process.env.PRISMALENS_DESKTOP_SMOKE = path.join(scratch, "smoke.png");
	process.env.PRISMALENS_DESKTOP_SMOKE_CONTROL = path.join(scratch, "control");
	delete process.env.PRISMALENS_WORKSPACE_DIR;
	delete process.env.PRISMALENS_DESKTOP_DEV_URL;
	(process as { resourcesPath?: string }).resourcesPath = path.join(scratch, "resources");
	const { SERVER_API_VERSION } = await import("prismalens/host/config");
	const network = vi.fn()
		.mockResolvedValueOnce(new Response(JSON.stringify({ instanceId: "remote-instance", version: "0.6.0", apiVersion: SERVER_API_VERSION }), { status: 200 }))
		.mockResolvedValueOnce(new Response(null, { status: 401 }));
	vi.stubGlobal("fetch", network);
	try {
		vi.resetModules();
		await import("./main.js");
		h.resolveReady();
		await vi.waitFor(() => expect(h.command).not.toBeNull());
		const command = h.command as unknown as NonNullable<typeof h.command>;
		await command({ id: 1, op: "connect", link: "http://example.test:3000/pair#abc123" });
		expect(network.mock.calls.map((call) => call[0])).toEqual([
			"http://example.test:3000/api/instance",
			"http://example.test:3000/api/pairing/redeem",
		]);
		expect(h.dialogs).toEqual([
			{ title: "PrismaLens", type: "question", message: "Connect to example.test:3000?", detail: "PrismaLens restarts and uses the server there. This computer's own server stays off until you choose Disconnect.", buttons: ["Connect", "Cancel"], defaultId: 0, cancelId: 1 },
			{ title: "PrismaLens", type: "error", message: "Can't connect to example.test:3000", detail: "Pairing the window failed: 401 This app saved nothing, but the link may be used up: there, run `pl pair --operator` for a new one, and if that server now lists a new device, remove it in its Settings → Devices.", buttons: ["OK"], defaultId: 0, cancelId: 0 },
		]);
		expect(existsSync(path.join(scratch, "home", "desktop", "connection.json"))).toBe(false);
		expect(h.calls).not.toContain("relaunch");
	} finally {
		vi.unstubAllGlobals();
		process.env = previous;
		(process as { resourcesPath?: string }).resourcesPath = resources;
		rmSync(scratch, { recursive: true, force: true });
	}
}, 60_000);

const LOCAL = "http://127.0.0.1:4321";
const REMOTE = "http://example.test:3000";
const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Boots main.ts to its main window, on this computer's server or a connected one. */
async function bootWindow(
	server: typeof LOCAL | typeof REMOTE,
	before: () => void = () => {},
) {
	const scratch = mkdtempSync(path.join(tmpdir(), "pl-window-"));
	const home = path.join(scratch, "home");
	const previous = { ...process.env };
	const { SERVER_API_VERSION, openHome } = await import("prismalens/host/config");
	const records: unknown[] = [];
	const host = process as { resourcesPath?: string };
	const resources = host.resourcesPath;
	host.resourcesPath = path.join(scratch, "resources");
	Object.assign(h, {
		boots: true,
		packaged: false,
		paths: new Map(),
		userDataDefault: path.join(scratch, "default"),
		readyHandlers: [],
		calls: [],
		dialogs: [],
		command: null,
		windows: [],
		emitted: [],
		flush: () => Promise.resolve(),
		flushes: 0,
		realPairing: false,
		cookieSets: [],
		answer: undefined,
	});
	h.appOn.clear();
	process.env.PRISMALENS_HOME = home;
	process.env.PRISMALENS_DESKTOP_SMOKE_CONTROL = path.join(scratch, "control");
	delete process.env.PRISMALENS_DESKTOP_SMOKE;
	delete process.env.PRISMALENS_WORKSPACE_DIR;
	delete process.env.PRISMALENS_DESKTOP_DEV_URL;
	if (server === LOCAL) process.env.PRISMALENS_DESKTOP_DEV_URL = LOCAL;
	else {
		mkdirSync(home, { recursive: true });
		openHome(home);
		mkdirSync(path.join(home, "desktop"), { recursive: true });
		writeFileSync(
			path.join(home, "desktop", "connection.json"),
			JSON.stringify({ url: REMOTE }),
		);
	}
	vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
		const { pathname } = new URL(url);
		const answered = h.answer?.(new URL(url), init);
		if (answered) return answered;
		if (pathname === "/health") return new Response("ok");
		if (pathname === "/api/instance")
			return Response.json({
				instanceId: "instance",
				version: "0.6.0",
				apiVersion: SERVER_API_VERSION,
			});
		if (pathname === "/api/thread-records")
			return Response.json({ data: records });
		return new Response(null, { status: 404 });
	});
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	cleanups.push(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		process.env = previous;
		host.resourcesPath = resources;
		h.boots = false;
		h.realPairing = false;
		h.answer = undefined;
		rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
	});
	before();
	vi.resetModules();
	await import("./main.js");
	h.resolveReady();
	const main = () => h.windows.find((w) => w.loads.includes(`${server}/`));
	await vi.waitFor(() => expect(main()).toBeDefined(), { timeout: 20_000 });
	return { window: main() as (typeof h.windows)[number], records };
}

it.each([
	{ where: "this computer's server", server: LOCAL, allowed: true },
	{ where: "a connected server", server: REMOTE, allowed: false },
] as const)(
	"gives the window on $where webview tag and browser bridge: $allowed",
	async ({ server, allowed }) => {
		const { window } = await bootWindow(server);
		const prefs = window.options.webPreferences ?? {};
		const args = (prefs.additionalArguments ?? []) as string[];
		expect({
			webviewTag: prefs.webviewTag === true,
			browserFlag: args.includes("--pl-browser"),
		}).toEqual({ webviewTag: allowed, browserFlag: allowed });
	},
	60_000,
);

const THREAD_ID = "6f1c2b7e-3a54-4d0e-9b8a-0c5d7e9f1a23";
const EVENT_ID = "a3d9e4f2-71b6-4c88-8e0d-2f6b9c1d5e47";
const EVENT_ID_2 = "c8b2f0a6-5d19-4e73-a1f4-9e3d6b7c0a58";
const NOTIFICATION_PATH = `/threads/${THREAD_ID}`;
const QUIET = { notice: null, active: [] as string[], body: "" };

/** What POST /api/attention/delivery answers; bootWindow resets `h.answer`, so install it in `before`. */
function deliveryFeed() {
	const feed = { answer: QUIET as unknown };
	const install = () => {
		h.answer = (url, init) =>
			url.pathname === "/api/attention/delivery" && init?.method === "POST"
				? Response.json(feed.answer)
				: undefined;
	};
	return { feed, install };
}

/** Boots the local window, shows one notification, and clicks it with the renderer live or crashed. */
async function clickNotification(crashed: boolean, beforeClick: (delivery: { answer: unknown }) => Promise<void> = async () => {}) {
	const { feed: delivery, install } = deliveryFeed();
	const { window, records } = await bootWindow(LOCAL, install);
	const emitted = (kind: string) => h.emitted.filter((e) => e.kind === kind);
	await vi.waitFor(() => expect(emitted("tick")).not.toEqual([]));
	records.push({
		id: THREAD_ID,
		status: "completed",
		summary: "done",
	});
	delivery.answer = {
		notice: { eventId: EVENT_ID, threadId: THREAD_ID, kind: "finished", channel: "native", interrupt: true, sound: false, count: 1 },
		active: [EVENT_ID],
		body: "A thread finished.",
	};
	await vi.advanceTimersByTimeAsync(15_000);
	await vi.waitFor(() => expect(emitted("notification")).toHaveLength(1));
	window.crashed = crashed;
	await beforeClick(delivery);
	window.sent.length = 0;
	await h.command?.({ id: 1, op: "click-notification", index: 0 } as never);
	return { window, delivery, emitted };
}

it.each(["/api/thread-records", "/api/attention/delivery"])("keeps the delivery session and click target after a failed %s poll", async (endpoint) => {
	const resets: boolean[] = [];
	const { window } = await clickNotification(false, async () => {
		h.answer = (url) => url.pathname === endpoint ? new Response(null, { status: 500 }) : undefined;
		await vi.advanceTimersByTimeAsync(15_000);
		h.answer = (url, init) => {
			if (url.pathname !== "/api/attention/delivery") return;
			resets.push(JSON.parse(String(init?.body)).reset);
			return Response.json({ ...QUIET, active: [EVENT_ID], target: { eventId: EVENT_ID, threadId: THREAD_ID } });
		};
		await vi.advanceTimersByTimeAsync(15_000);
	});
	expect({ resets, routes: window.sent.filter(([c]) => c === "prismalens:route") }).toEqual({
		resets: [false], routes: [["prismalens:route", NOTIFICATION_PATH]],
	});
}, 60_000);

it("an event during a one-poll /api/thread-records outage shows one notification on recovery, with no delivery reset, and its click opens that thread", async () => {
	const resets: boolean[] = [];
	let down = false;
	const { window, records } = await bootWindow(LOCAL, () => {
		h.answer = (url, init) => {
			if (url.pathname === "/api/thread-records" && down) return new Response(null, { status: 500 });
			if (url.pathname !== "/api/attention/delivery" || init?.method !== "POST") return undefined;
			const { reset } = JSON.parse(String(init.body)) as { reset: boolean };
			resets.push(reset);
			return Response.json(reset
				? QUIET
				: {
					notice: { eventId: EVENT_ID, threadId: THREAD_ID, kind: "finished", channel: "native", interrupt: true, sound: false, count: 1 },
					active: [EVENT_ID],
					body: "A thread finished.",
					target: { eventId: EVENT_ID, threadId: THREAD_ID },
				});
		};
	});
	const emitted = (kind: string) => h.emitted.filter((e) => e.kind === kind);
	await vi.waitFor(() => expect(resets).toEqual([true]));
	down = true;
	records.push({ id: THREAD_ID, status: "completed", summary: "done" });
	await vi.advanceTimersByTimeAsync(15_000);
	expect({ resets, notifications: emitted("notification").length }).toEqual({ resets: [true], notifications: 0 });
	down = false;
	await vi.advanceTimersByTimeAsync(15_000);
	await vi.waitFor(() => expect(emitted("notification")).toHaveLength(1));
	window.sent.length = 0;
	await h.command?.({ id: 1, op: "click-notification", index: 0 } as never);
	expect({
		resets,
		notifications: emitted("notification").length,
		routes: window.sent.filter(([c]) => c === "prismalens:route"),
	}).toEqual({ resets: [true, false], notifications: 1, routes: [["prismalens:route", NOTIFICATION_PATH]] });
}, 60_000);

it("a sound-only burst cannot redirect an earlier visual notification", async () => {
	const { window } = await clickNotification(false, async (delivery) => {
		const threadId = "7f1c2b7e-3a54-4d0e-9b8a-0c5d7e9f1a24";
		delivery.answer = {
			notice: { channel: "native", eventId: EVENT_ID_2, threadId, interrupt: true, sound: true },
			active: [EVENT_ID, EVENT_ID_2], target: { eventId: EVENT_ID_2, threadId }, body: "",
		};
		await vi.advanceTimersByTimeAsync(15_000);
	});
	expect(window.sent.filter(([c]) => c === "prismalens:route")).toEqual([["prismalens:route", "/"]]);
}, 60_000);

it("sends a clicked notification's path to the loaded window as a route and reloads nothing", async () => {
	const { window } = await clickNotification(false);
	expect(window.sent.filter(([c]) => c === "prismalens:route")).toEqual([
		["prismalens:route", NOTIFICATION_PATH],
	]);
	expect(window.loads).toEqual([`${LOCAL}/`]);
}, 60_000);

it("loads a clicked notification's exact URL, and sends no route, when the window is on the app's origin but its renderer crashed", async () => {
	const { window } = await clickNotification(true);
	expect(window.sent.filter(([c]) => c === "prismalens:route")).toEqual([]);
	expect(window.loads).toEqual([`${LOCAL}/`, `${LOCAL}${NOTIFICATION_PATH}`]);
}, 60_000);

it("routes a click on a notification that was silently updated to a group to Home, with no second notification", async () => {
	const { window, emitted } = await clickNotification(false, async (delivery) => {
		delivery.answer = {
			notice: { eventId: EVENT_ID_2, threadId: null, kind: "finished", channel: "native", interrupt: false, sound: false, count: 2 },
			active: [EVENT_ID, EVENT_ID_2],
			body: "2 threads finished.",
		};
		await vi.advanceTimersByTimeAsync(15_000);
	});
	expect({
		notifications: emitted("notification").length,
		routes: window.sent.filter(([c]) => c === "prismalens:route"),
	}).toEqual({ notifications: 1, routes: [["prismalens:route", "/"]] });
}, 60_000);

it("holds a quit with no backend of its own until the browser session is flushed", async () => {
	await bootWindow(LOCAL);
	let flushed = () => {};
	h.flush = () =>
		new Promise<void>((resolve) => {
			flushed = resolve;
		});
	const quit = () => {
		const event = { preventDefault: vi.fn() };
		for (const listener of h.appOn.get("before-quit") ?? []) listener(event);
		return event.preventDefault.mock.calls.length;
	};
	expect(quit()).toBe(1);
	await vi.waitFor(() => expect(h.flushes).toBe(1));
	expect(h.calls).not.toContain("quit");
	flushed();
	await vi.waitFor(() => expect(h.calls).toContain("quit"));
	expect(quit()).toBe(0);
}, 60_000);

it("pairs this computer's window on a fresh pairing, redeeming a fresh operator link into the app's own session", async () => {
	const redeems: Array<{ url: string; origin: string | null; body: unknown }> = [];
	const { window } = await bootWindow(LOCAL, () => {
		h.realPairing = true;
		h.answer = (url, init) => {
			if (url.pathname !== "/api/pairing/redeem") return undefined;
			redeems.push({
				url: url.href,
				origin: new Headers(init?.headers).get("origin"),
				body: JSON.parse(String(init?.body)),
			});
			return Response.json({ deviceKey: "dk", terminalKey: "tk" }, {
				headers: { "set-cookie": `${deviceCookieName("instance")}=device-from-redeem; Path=/` },
			});
		};
	});
	expect({
		redeems,
		cookies: h.cookieSets.map(({ url, name, value, httpOnly, sameSite, path: at }) => ({ url, name, value, httpOnly, sameSite, path: at })),
		keys: ["device-keys.json", "terminal-keys.json"].map((name) =>
			JSON.parse(readFileSync(path.join(h.paths.get("userData") ?? "", name), "utf8")),
		),
		loads: window.loads,
	}).toEqual({
		redeems: [{ url: `${LOCAL}/api/pairing/redeem`, origin: LOCAL, body: { token: "operator-link", name: "Desktop app" } }],
		cookies: [{ url: LOCAL, name: deviceCookieName("instance"), value: "device-from-redeem", httpOnly: true, sameSite: "lax", path: "/" }],
		keys: [{ instance: "dk" }, { instance: "tk" }],
		loads: [`${LOCAL}/`],
	});
}, 60_000);

it("prepares the browser session once, after userData and before ready", async () => {
	await bootWindow(LOCAL);
	const order = h.calls.filter(
		(call) => call === "prepareBrowserSession" || call === "whenReady" || call.startsWith("setPath:userData:"),
	);
	expect(order.map((call) => call.replace(/^(setPath:userData):.*/, "$1"))).toEqual([
		"setPath:userData",
		"prepareBrowserSession",
		"whenReady",
	]);
}, 60_000);

// Connect and Disconnect leave through app.quit(), which fires before-quit before any window closes.
it("tells the window-hiding rule it is quitting as soon as a quit starts", async () => {
	await bootWindow(LOCAL);
	const before = h.quitting?.();
	for (const listener of h.appOn.get("before-quit") ?? []) listener({ preventDefault: () => {} });
	expect({ before, after: h.quitting?.() }).toEqual({ before: false, after: true });
}, 60_000);
