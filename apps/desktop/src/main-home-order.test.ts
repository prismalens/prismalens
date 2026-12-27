// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The desktop shell's startup order for the PrismaLens home, shown by loading the real
 * `main.ts` under a mocked `electron` and recording what it calls, in order.
 * Not shown: Electron itself honouring `setPath` (a packaged run, `smoke-native.mjs`).
 */

import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	writeFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	const state = {
		calls: [] as string[],
		packaged: true,
		paths: new Map<string, string>(),
		userDataDefault: "",
		readyHandlers: [] as Array<() => void>,
		openAtLogin: false,
		loginReads: 0,
		loginWrites: [] as unknown[],
		trayMenus: [] as Array<
			Array<{
				label?: string;
				type?: string;
				checked?: boolean;
				click?: () => void;
			}>
		>,
		resolveReady: (() => {}) as () => void,
		spawned: null as null | {
			command: string;
			args: string[];
			env: NodeJS.ProcessEnv;
		},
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
		isReady: () => true,
		getLoginItemSettings: () => {
			h.loginReads++;
			return { openAtLogin: h.openAtLogin };
		},
		setLoginItemSettings: (settings: { openAtLogin: boolean }) => {
			h.loginWrites.push(settings);
			h.openAtLogin = settings.openAtLogin;
		},
	});
	const dialog = fallback({
		showMessageBox: async (options: { buttons: string[] }) => {
			h.calls.push(`showMessageBox:${options.buttons.join("|")}`);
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
		Menu: fallback({ buildFromTemplate: (template: unknown) => template }),
		nativeImage: fallback({ createFromPath: () => fallback({}) }),
		nativeTheme: fallback({}),
		session: fallback({}),
		shell: fallback({}),
		BrowserWindow: klass(),
		Notification: klass(),
		Tray: class {
			setToolTip(text: string) {
				h.calls.push(`tooltip:${text}`);
			}
			setTitle = vi.fn();
			setContextMenu(menu: (typeof h.trayMenus)[number]) {
				h.trayMenus.push(menu);
			}
			on = vi.fn();
		},
	};
});
// Records the call; the real one takes the profile lock, an open SQLite file in the scratch home.
vi.mock("./browser-session.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./browser-session.js")>()),
	prepareBrowserSession: () => {
		h.calls.push("prepareBrowserSession");
	},
	flushBrowserSession: async () => {},
}));
vi.mock("electron-context-menu", () => ({ default: vi.fn() }));
vi.mock("electron-window-state", () => ({
	default: vi.fn(() => ({ manage: vi.fn(), x: 0, y: 0, width: 1, height: 1 })),
}));
vi.mock("./login-shell-path.js", () => ({
	readLoginShellEnv: async () => null,
}));
vi.mock("./backend.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./backend.js")>()),
	resolveBackendMain: () => path.join(path.sep, "fake", "prismalens.js"),
	startBackend: (plan: {
		command: string;
		args: string[];
		env: NodeJS.ProcessEnv;
	}) => {
		h.calls.push("spawn");
		h.spawned = plan;
		throw new Error("test stops at the spawn");
	},
}));
vi.mock("./supervisor.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("./supervisor.js")>()),
	portFree: async () => true,
}));

const REPO = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"..",
);
// A cold import of main.js takes over 5 s on a loaded CI machine.
const LOAD_TIMEOUT = 60_000;
const TITLE = "PrismaLens could not start";
const KEYS = [
	"PRISMALENS_HOME",
	"PRISMALENS_WORKSPACE_DIR",
	"PRISMALENS_DESKTOP_DEV_URL",
	"PRISMALENS_DESKTOP_SMOKE",
	"PRISMALENS_UPDATE_CHECK",
	"USERPROFILE",
	"HOME",
	"VITEST",
	"JEST_WORKER_ID",
];

let scratch = "";
let saved: Record<string, string | undefined> = {};
let savedResources: string | undefined;

const retired = (value: string) =>
	`PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${value}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`;

/** The home guard's test markers are dropped where a case needs PRISMALENS_HOME unset. */
const unguarded = () => {
	delete process.env.VITEST;
	delete process.env.JEST_WORKER_ID;
};

/** The import in flight, so afterEach can drain it: a late one would record into the next case. */
let pendingImport: Promise<unknown> = Promise.resolve();

async function loadShell(): Promise<void> {
	vi.resetModules();
	pendingImport = import("./main.js");
	await pendingImport;
}

async function fireReady(): Promise<void> {
	h.resolveReady();
	for (const cb of h.readyHandlers) cb();
}

const named = (prefix: string) => h.calls.filter((c) => c.startsWith(prefix));
const events = () =>
	h.calls.filter(
		(c) =>
			c === "requestSingleInstanceLock" ||
			c === "spawn" ||
			c === "quit" ||
			c.startsWith("setPath:") ||
			c.startsWith("showErrorBox:"),
	);

beforeEach(() => {
	saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
	savedResources = (process as { resourcesPath?: string }).resourcesPath;
	const base = process.env.PRISMALENS_TEST_ROOT ?? tmpdir();
	scratch = realpathSync(mkdtempSync(path.join(base, "pl-main-home-")));
	process.env.HOME = scratch;
	process.env.USERPROFILE = scratch;
	h.userDataDefault = path.join(scratch, "electron-default");
	mkdirSync(h.userDataDefault, { recursive: true });
	(process as { resourcesPath?: string }).resourcesPath = path.join(
		scratch,
		"resources",
	);
	h.calls = [];
	h.paths = new Map();
	h.readyHandlers = [];
	h.resolveReady = () => {};
	h.spawned = null;
	h.packaged = true;
	h.openAtLogin = false;
	h.loginReads = 0;
	h.loginWrites = [];
	h.trayMenus = [];
	for (const k of [
		"PRISMALENS_HOME",
		"PRISMALENS_WORKSPACE_DIR",
		"PRISMALENS_DESKTOP_DEV_URL",
	])
		delete process.env[k];
	// Skips registerLauncher, which would write the real machine's launcher.
	process.env.PRISMALENS_DESKTOP_SMOKE = path.join(scratch, "smoke.png");
});

afterEach(async () => {
	await pendingImport.catch(() => {});
	pendingImport = Promise.resolve();
	for (const k of KEYS) {
		if (saved[k] === undefined) delete process.env[k];
		else process.env[k] = saved[k];
	}
	(process as { resourcesPath?: string }).resourcesPath = savedResources;
	rmSync(scratch, { recursive: true, force: true });
}, LOAD_TIMEOUT);

/** Loads the shell and returns once its first tray menu is built, as `platform`. */
async function buildTrayOn(platform: NodeJS.Platform): Promise<void> {
	process.env.PRISMALENS_HOME = path.join(scratch, "home");
	process.env.PRISMALENS_UPDATE_CHECK = "off";
	vi.doMock("./splash.js", () => ({
		startWithSplash: ({ openMain }: { openMain: () => void }) => openMain(),
	}));
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
	);
	vi.stubGlobal("setInterval", vi.fn());
	await loadShell();
	// Stubbed after the load: the home is resolved on the host's real platform.
	Object.defineProperty(process, "platform", { value: platform });
	await fireReady();
	await vi.waitFor(() =>
		expect(h.trayMenus.at(-1)?.at(-1)?.label).toBe("Quit"),
	);
}

const loginItems = (menu: (typeof h.trayMenus)[number]) =>
	menu.filter((item) => item.label === "Start at login");

describe("the desktop tray's Start at login", { timeout: LOAD_TIMEOUT }, () => {
	const platform = Object.getOwnPropertyDescriptor(
		process,
		"platform",
	) as PropertyDescriptor;

	afterEach(() => {
		Object.defineProperty(process, "platform", platform);
		vi.unstubAllGlobals();
		vi.doUnmock("./splash.js");
	});

	it("is not offered on Linux, and login settings are never read or written", async () => {
		await buildTrayOn("linux");

		const menu = h.trayMenus.at(-1) ?? [];
		expect({
			loginItems: loginItems(menu),
			last: menu.at(-1)?.label,
			reads: h.loginReads,
			writes: h.loginWrites,
		}).toEqual({ loginItems: [], last: "Quit", reads: 0, writes: [] });
	});

	it.each([
		["win32", false],
		["win32", true],
		["darwin", false],
		["darwin", true],
	] as const)(
		"on packaged %s with openAtLogin %s, shows that value, writes its opposite on click and shows the new one",
		async (os, initial) => {
			h.openAtLogin = initial;
			await buildTrayOn(os);

			const shown = () => loginItems(h.trayMenus.at(-1) ?? []);
			const checkbox = (checked: boolean) => [
				{
					label: "Start at login",
					type: "checkbox",
					checked,
					click: expect.any(Function),
				},
			];
			expect(shown()).toEqual(checkbox(initial));
			expect(h.loginWrites).toEqual([]);

			shown()[0]?.click?.();

			expect(h.loginWrites).toEqual([{ openAtLogin: !initial }]);
			await vi.waitFor(() => expect(shown()).toEqual(checkbox(!initial)));
		},
	);
});

describe("the desktop shell and the PrismaLens home", {
	timeout: LOAD_TIMEOUT,
}, () => {
	it("shows Server stopped in the tray when Electron is ready without a backend", async () => {
		process.env.PRISMALENS_HOME = path.join(scratch, "home");
		h.packaged = false;
		vi.doMock("./splash.js", () => ({
			startWithSplash: ({ openMain }: { openMain: () => void }) => openMain(),
		}));
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
		);
		vi.stubGlobal("setInterval", vi.fn());
		try {
			await loadShell();
			await fireReady();
			await vi.waitFor(() => expect(named("tooltip:")).toHaveLength(2));
			expect(named("tooltip:")).toEqual([
				"tooltip:PrismaLens",
				"tooltip:PrismaLens: Server stopped",
			]);
		} finally {
			vi.unstubAllGlobals();
			vi.doUnmock("./splash.js");
		}
	});

	it("refuses to move a 0.5 home with an unreadable lock and quits without relaunching", async () => {
		delete process.env.PRISMALENS_DESKTOP_SMOKE;
		const home = path.join(scratch, "legacy");
		const lock = path.join(home, "prismalens.lock");
		mkdirSync(home);
		writeFileSync(path.join(home, "prismalens.db"), "database");
		writeFileSync(lock, "{broken");
		process.env.PRISMALENS_HOME = home;

		await loadShell();
		await fireReady();
		await vi.waitFor(() => expect(h.calls).toContain("quit"));

		expect(named("showMessageBox:")).toEqual([
			"showMessageBox:Move it aside and start fresh|Quit",
		]);
		expect(named("showErrorBox:")).toEqual([
			`showErrorBox:${TITLE}|${lock} can't be read, so it's unknown whether PrismaLens 0.5 is running on ${home}; quit PrismaLens 0.5, delete that file, and try again. Nothing was changed.`,
		]);
		expect(readdirSync(home).sort()).toEqual(["prismalens.db", "prismalens.lock"]);
		expect(readFileSync(path.join(home, "prismalens.db"), "utf8")).toBe("database");
		expect(readFileSync(lock, "utf8")).toBe("{broken");
		expect(readdirSync(scratch).filter((name) => name.startsWith("legacy-0.5-"))).toEqual([]);
		expect(h.calls).not.toContain("relaunch");
	});

	it("moves the default folder's 0.5 home aside when asked, and the next start opens a new home there", async () => {
		delete process.env.PRISMALENS_DESKTOP_SMOKE;
		unguarded();
		const home = path.join(scratch, ".prismalens");
		mkdirSync(home);
		writeFileSync(path.join(home, "prismalens.db"), "database");
		writeFileSync(path.join(home, "instance.json"), '{"port":6473}');

		await loadShell();
		expect(h.calls).not.toContain("requestSingleInstanceLock");
		await fireReady();
		await vi.waitFor(() => expect(h.calls).toContain("quit"));

		expect(named("showMessageBox:")).toEqual([
			"showMessageBox:Move it aside and start fresh|Quit",
		]);
		expect(named("showErrorBox:")).toEqual([]);
		expect(h.calls).toContain("relaunch");
		const aside = readdirSync(scratch).filter((name) => name.startsWith(".prismalens"));
		expect(aside).toEqual([expect.stringMatching(/^\.prismalens-0\.5-\d{8}$/)]);
		const old = path.join(scratch, aside[0] ?? "");
		const files = () =>
			Object.fromEntries(readdirSync(old).map((name) => [name, readFileSync(path.join(old, name), "utf8")]));
		expect(files()).toEqual({ "instance.json": '{"port":6473}', "prismalens.db": "database" });

		await loadShell();
		expect(h.calls).toContain("requestSingleInstanceLock");
		expect(readdirSync(home)).toEqual(["home.json"]);
		expect(files()).toEqual({ "instance.json": '{"port":6473}', "prismalens.db": "database" });
	});

	it.each(["legacy", "foreign"] as const)(
		"reports a refused %s home to stderr and exits in smoke mode without changing it",
		async (kind) => {
			const home = path.join(scratch, kind);
			mkdirSync(home);
			const files = kind === "legacy"
				? { "prismalens.db": "database", "prismalens.lock": "{broken" }
				: { "notes.txt": "personal data" };
			for (const [name, contents] of Object.entries(files)) {
				writeFileSync(path.join(home, name), contents);
			}
			process.env.PRISMALENS_HOME = home;
			const message = kind === "legacy"
				? `${home} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${home}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`
				: `${home} isn't empty and isn't a PrismaLens home; choose a new or empty folder. Nothing was changed.`;
			const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
			try {
				await loadShell();
				await fireReady();
				await vi.waitFor(() => expect(h.calls.some((call) => call === "quit" || call.startsWith("exit:"))).toBe(true));

				expect({
					dialogs: [...named("showMessageBox:"), ...named("showErrorBox:")],
					exits: named("exit:"),
					relaunch: h.calls.includes("relaunch"),
					quit: h.calls.includes("quit"),
					stderr: stderr.mock.calls.map((call) => call[0]),
					entries: readdirSync(home).sort(),
					contents: Object.fromEntries(Object.keys(files).map((name) => [name, readFileSync(path.join(home, name), "utf8")])),
					siblings: readdirSync(scratch).filter((name) => name.startsWith(`${kind}-0.5-`)),
				}).toEqual({
					dialogs: [], exits: ["exit:3"], relaunch: false, quit: false,
					stderr: [`${message}\n`], entries: Object.keys(files).sort(), contents: files, siblings: [],
				});
			} finally {
				stderr.mockRestore();
			}
		},
	);

	it("with PRISMALENS_HOME set, sets userData to <H>/desktop before requesting the single-instance lock and before ready", async () => {
		const home = path.join(scratch, "home");
		process.env.PRISMALENS_HOME = home;

		await loadShell();

		// Nothing has fired `ready` yet: this is the module-load order.
		expect(events()).toEqual([
			`setPath:userData:${path.join(home, "desktop")}`,
			"requestSingleInstanceLock",
		]);
	});

	it("with PRISMALENS_HOME set, prepares the browser session once, after userData and before ready", async () => {
		process.env.PRISMALENS_HOME = path.join(scratch, "home");

		await loadShell();

		expect(
			h.calls
				.filter((call) => call === "prepareBrowserSession" || call === "whenReady" || call.startsWith("setPath:userData:"))
				.map((call) => call.replace(/^(setPath:userData):.*/, "$1")),
		).toEqual(["setPath:userData", "prepareBrowserSession", "whenReady"]);
	});

	it("prepares no browser session for a home it refuses", async () => {
		const home = path.join(scratch, "foreign");
		mkdirSync(home);
		writeFileSync(path.join(home, "notes.txt"), "personal data");
		process.env.PRISMALENS_HOME = home;
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			await loadShell();
			await fireReady();
			await vi.waitFor(() => expect(named("exit:")).toEqual(["exit:3"]));
			expect(h.calls).not.toContain("prepareBrowserSession");
		} finally {
			stderr.mockRestore();
		}
	});

	it("unpacked from source with PRISMALENS_HOME unset, sets userData to <dev home>/desktop before the single-instance lock and before ready", async () => {
		h.packaged = false;
		unguarded();

		await loadShell();

		const [setPath, lock, ...rest] = events();
		const expected = new RegExp(
			`^setPath:userData:${escape(path.join(scratch, ".prismalens-dev", `${path.basename(REPO)}-`))}[0-9a-f]{8}${escape(`${path.sep}desktop`)}$`,
		);
		expect({ setPath, lock, rest }).toEqual({
			setPath: expect.stringMatching(expected),
			lock: "requestSingleInstanceLock",
			rest: [],
		});
		const devHome = path.dirname(h.paths.get("userData") ?? "");
		expect(
			JSON.parse(readFileSync(path.join(devHome, "home.json"), "utf8")).format,
		).toBe(1);
	});

	it("spawns the backend with PRISMALENS_HOME=<H> in its environment and --home <H>, never --workspace", async () => {
		const home = path.join(scratch, "home");
		process.env.PRISMALENS_HOME = home;
		await loadShell();

		await fireReady();
		await vi.waitFor(() => expect(h.spawned).not.toBeNull(), {
			timeout: LOAD_TIMEOUT / 2,
		});

		const spawned = h.spawned as NonNullable<typeof h.spawned>;
		expect({
			home: spawned.env.PRISMALENS_HOME,
			homeFlag: spawned.args.slice(spawned.args.indexOf("--home")),
			workspaceFlag: spawned.args.includes("--workspace"),
			retiredVariable: spawned.env.PRISMALENS_WORKSPACE_DIR,
		}).toEqual({
			home,
			homeFlag: ["--home", home],
			workspaceFlag: false,
			retiredVariable: undefined,
		});
	});

	it("unpacked from source with PRISMALENS_HOME unset, spawns the backend with PRISMALENS_HOME set to the folder whose desktop subfolder is userData", async () => {
		h.packaged = false;
		unguarded();
		// The dev home is created under the user home: keep that off the real one.
		const userHome = path.join(scratch, "user");
		mkdirSync(userHome, { recursive: true });
		process.env.USERPROFILE = userHome;
		process.env.HOME = userHome;
		await loadShell();

		await fireReady();
		await vi.waitFor(() => expect(h.spawned).not.toBeNull(), {
			timeout: LOAD_TIMEOUT / 2,
		});

		const spawned = h.spawned as NonNullable<typeof h.spawned>;
		const userData = h.paths.get("userData");
		expect({
			home: spawned.env.PRISMALENS_HOME,
			homeFlag: spawned.args[spawned.args.indexOf("--home") + 1],
			userData,
		}).toEqual({
			home: path.dirname(userData ?? ""),
			homeFlag: path.dirname(userData ?? ""),
			userData: expect.stringMatching(
				new RegExp(
					`^${escape(path.join(userHome, ".prismalens-dev", `${path.basename(REPO)}-`))}[0-9a-f]{8}${escape(`${path.sep}desktop`)}$`,
				),
			),
		});
	});

	it("with the retired PRISMALENS_WORKSPACE_DIR set, shows the R1 error box after ready, then quits, and never requests the lock or spawns", async () => {
		delete process.env.PRISMALENS_DESKTOP_SMOKE;
		const value = path.join(scratch, "old-workspace");
		process.env.PRISMALENS_WORKSPACE_DIR = value;
		unguarded();

		await loadShell();
		expect(events()).toEqual([]);

		await fireReady();
		await vi.waitFor(
			() =>
				expect(named("showErrorBox:")).toEqual([
					`showErrorBox:${TITLE}|${retired(value)}`,
				]),
			{ timeout: 2000 },
		);
		await vi.waitFor(() => expect(h.calls).toContain("quit"), {
			timeout: 2000,
		});
		await new Promise((r) => setTimeout(r, 100));

		expect(events()).toEqual([
			`showErrorBox:${TITLE}|${retired(value)}`,
			"quit",
		]);
	});

	it("with the retired PRISMALENS_WORKSPACE_DIR set beside PRISMALENS_HOME, still shows the R1 error box after ready, then quits, and never requests the lock or spawns", async () => {
		delete process.env.PRISMALENS_DESKTOP_SMOKE;
		const value = path.join(scratch, "old-workspace");
		process.env.PRISMALENS_WORKSPACE_DIR = value;
		process.env.PRISMALENS_HOME = path.join(scratch, "home");

		await loadShell();
		expect(events()).not.toContain("requestSingleInstanceLock");

		await fireReady();
		await vi.waitFor(
			() =>
				expect(named("showErrorBox:")).toEqual([
					`showErrorBox:${TITLE}|${retired(value)}`,
				]),
			{ timeout: 2000 },
		);
		await vi.waitFor(() => expect(h.calls).toContain("quit"), {
			timeout: 2000,
		});
		await new Promise((r) => setTimeout(r, 100));

		expect(events().filter((e) => !e.startsWith("setPath:"))).toEqual([
			`showErrorBox:${TITLE}|${retired(value)}`,
			"quit",
		]);
	});

	it("in smoke mode, refuses the retired workspace variable on stderr and exits without a dialog or spawn", async () => {
		const value = path.join(scratch, "old-workspace");
		process.env.PRISMALENS_WORKSPACE_DIR = value;
		const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
		try {
			await loadShell();
			await fireReady();
			await vi.waitFor(() => expect(h.calls).toContain("exit:3"));

			expect({
				dialogs: [...named("showMessageBox:"), ...named("showErrorBox:")],
				exits: named("exit:"),
				quit: h.calls.includes("quit"),
				spawn: h.spawned,
				stderr: stderr.mock.calls.map((call) => call[0]),
			}).toEqual({
				dialogs: [], exits: ["exit:3"], quit: false, spawn: null,
				stderr: [`${retired(value)}\n`],
			});
		} finally {
			stderr.mockRestore();
		}
	});
});

function escape(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
