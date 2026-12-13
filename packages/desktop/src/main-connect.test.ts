// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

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
	};
	return state;
});

vi.mock("electron", () => {
	const fallback = (base: Record<string | symbol, unknown>) =>
		new Proxy(base, {
			get: (target, key) => {
				if (key in target) return target[key];
				if (key === "then" || typeof key === "symbol") return undefined;
				return vi.fn();
			},
		});
	const app = fallback({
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
			if (event === "ready") h.readyHandlers.push(cb);
		},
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
	const klass = () =>
		new Proxy(function Mock() {}, {
			construct: () => fallback({}),
			get: (target, key) =>
				key in target ? Reflect.get(target, key) : vi.fn(),
		});
	return {
		app,
		dialog,
		ipcMain: fallback({}),
		clipboard: fallback({}),
		Menu: fallback({}),
		nativeImage: fallback({}),
		nativeTheme: fallback({}),
		session: fallback({}),
		shell: fallback({}),
		BrowserWindow: klass(),
		Notification: klass(),
		Tray: klass(),
	};
});
vi.mock("electron-context-menu", () => ({ default: vi.fn() }));
vi.mock("electron-window-state", () => ({
	default: vi.fn(() => ({ manage: vi.fn(), x: 0, y: 0, width: 1, height: 1 })),
}));
vi.mock("./smoke-control.js", () => ({
	startSmokeControl: (_dir: string, command: typeof h.command) => {
		h.command = command;
		return null;
	},
}));
vi.mock("./splash.js", async (original) => ({
	...(await original<typeof import("./splash.js")>()),
	startWithSplash: () => new Promise(() => {}),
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
