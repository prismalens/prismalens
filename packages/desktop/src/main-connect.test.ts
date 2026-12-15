// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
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
		}>,
		emitted: [] as Array<{ kind: string }>,
		flush: (() => Promise.resolve()) as () => Promise<void>,
		flushes: 0,
	};
	return state;
});

vi.mock("./browser-session.js", async (original) => ({
	...(await original<Record<string, unknown>>()),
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
			h.boots ? Promise.resolve("device-token") : real.operatorToken(deps),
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
		const record = { options, loads: [] as string[], sent: [] as unknown[][] };
		h.windows.push(record);
		const webContents = deep({
			on: events.on.bind(events),
			once: events.once.bind(events),
			getURL: () => record.loads.at(-1) ?? "",
			isLoading: () => false,
			isLoadingMainFrame: () => false,
			isDestroyed: () => false,
			send: (...args: unknown[]) => record.sent.push(args),
		});
		return deep({
			webContents,
			isMinimized: () => false,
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
		cookies: deep({ get: async () => [], set: async () => {} }),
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
		protocol: deep(),
		screen: deep(),
		session: deep({
			defaultSession,
			fromPath: () => deep(),
			fromPartition: () => deep(),
		}),
		shell: deep(),
		BrowserWindow,
		Notification: deep(),
		Tray: deep(),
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
	const { SERVER_API_VERSION } = await import("@prismalens/config");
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
async function bootWindow(server: typeof LOCAL | typeof REMOTE) {
	const scratch = mkdtempSync(path.join(tmpdir(), "pl-window-"));
	const home = path.join(scratch, "home");
	const previous = { ...process.env };
	const { SERVER_API_VERSION, openHome } = await import("@prismalens/config");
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
	vi.stubGlobal("fetch", async (url: string) => {
		const { pathname } = new URL(url);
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
		rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
	});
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

it("sends a clicked notification's path to the loaded window as a route and reloads nothing", async () => {
	const { window, records } = await bootWindow(LOCAL);
	const emitted = (kind: string) => h.emitted.filter((e) => e.kind === kind);
	await vi.waitFor(() => expect(emitted("tick")).not.toEqual([]));
	records.push({
		id: "t1",
		incidentId: "i1",
		status: "completed",
		summary: "done",
		kind: "report",
	});
	await vi.advanceTimersByTimeAsync(15_000);
	await vi.waitFor(() => expect(emitted("notification")).toHaveLength(1));
	await h.command?.({ id: 1, op: "click-notification", index: 0 } as never);
	expect(window.sent.filter(([c]) => c === "prismalens:route")).toEqual([
		["prismalens:route", "/incidents/i1/conversation?thread=t1"],
	]);
	expect(window.loads).toEqual([`${LOCAL}/`]);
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
