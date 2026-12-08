// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import {
	APP_USER_MODEL_ID,
	DESKTOP_ENTRY_MARKER,
	desktopEntry,
	desktopEntryExec,
	applyLauncherPlan,
	launcherIo,
	installedByInstaller,
	type AppStamp,
	type LauncherEnv,
	planLauncher,
	readAppStamp,
	receiptPaths,
	type Shortcut,
} from "./launcher.js";

const winExe = "C:\\Users\\ada\\Downloads\\win-unpacked\\PrismaLens.exe";
const lnk = win32.join("C:\\Users\\ada\\AppData\\Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "PrismaLens.lnk");
const linuxExe = "/home/ada/Downloads/linux-unpacked/prismalens";
const linuxIcon = "/home/ada/Downloads/linux-unpacked/resources/icon.png";
const entryPath = posix.join("/home/ada/.local/share", "applications", "prismalens.desktop");

function env(platform: NodeJS.Platform, files: Record<string, string>, over: Partial<LauncherEnv> = {}): LauncherEnv {
	return {
		platform,
		execPath: platform === "win32" ? winExe : linuxExe,
		resourcesPath: "/home/ada/Downloads/linux-unpacked/resources",
		home: "/home/ada",
		appData: "C:\\Users\\ada\\AppData\\Roaming",
		// Windows paths are case-insensitive, as on its file system.
		exists: (p) =>
			platform === "win32"
				? Object.keys(files).some((f) => f.toLowerCase() === p.toLowerCase())
				: p in files,
		readText: (p) => files[p] ?? null,
		isLink: () => false,
		stamp: null,
		...over,
	};
}
const noShortcut = () => null;
const shortcutTo = (s: Shortcut) => () => s;
const winOptions = {
	target: winExe,
	icon: winExe,
	iconIndex: 0,
	appUserModelId: APP_USER_MODEL_ID,
	description: "PrismaLens desktop app",
};

describe("planLauncher on Windows", () => {
	it("creates a Start menu shortcut to this copy, with its icon and AppUserModelID, when there is none", () => {
		expect(planLauncher(env("win32", {}), noShortcut)).toEqual({
			kind: "shortcut",
			path: lnk,
			operation: "create",
			options: winOptions,
		});
	});

	it("adds the AppUserModelID to the installer's shortcut to this copy", () => {
		const files = { [lnk]: "", [winExe]: "" };
		expect(planLauncher(env("win32", files), shortcutTo({ target: winExe.toUpperCase() }))).toEqual({
			kind: "shortcut",
			path: lnk,
			operation: "update",
			options: winOptions,
		});
	});

	it("replaces a shortcut whose app was deleted", () => {
		const files = { [lnk]: "" };
		expect(planLauncher(env("win32", files), shortcutTo({ target: "C:\\gone\\PrismaLens.exe" }))).toMatchObject({
			kind: "shortcut",
			operation: "replace",
		});
	});

	it("leaves a shortcut to another copy that still exists, and one already up to date", () => {
		const other = "C:\\Users\\ada\\AppData\\Local\\prismalens\\desktop\\0.5.7\\PrismaLens.exe";
		expect(planLauncher(env("win32", { [lnk]: "", [other]: "" }), shortcutTo({ target: other }))).toEqual({
			kind: "none",
			reason: `${lnk} opens ${other}`,
		});
		const current = { target: winExe, appUserModelId: APP_USER_MODEL_ID };
		expect(planLauncher(env("win32", { [lnk]: "", [winExe]: "" }), shortcutTo(current))).toEqual({
			kind: "none",
			reason: "up to date",
		});
	});
});

describe("planLauncher on Linux", () => {
	it("writes a desktop entry under XDG_DATA_HOME that runs this copy with its icon", () => {
		const plan = planLauncher(env("linux", { [linuxIcon]: "" }, { xdgDataHome: "/xdg" }), noShortcut);
		expect(plan).toEqual({
			kind: "desktop-entry",
			path: posix.join("/xdg", "applications", "prismalens.desktop"),
			contents: [
				"[Desktop Entry]",
				"Type=Application",
				"Name=PrismaLens",
				"Comment=Run the coding agents you already use",
				`Exec=env "${linuxExe}"`,
				`Icon=${linuxIcon}`,
				"Terminal=false",
				"Categories=Development;",
				"StartupWMClass=PrismaLens",
				DESKTOP_ENTRY_MARKER,
				"",
			].join("\n"),
		});
	});

	it("rewrites its own entry once that entry's app is gone, and leaves an entry it didn't write", () => {
		const stale = desktopEntry("/gone/prismalens", null);
		expect(planLauncher(env("linux", { [entryPath]: stale }), noShortcut)).toEqual({
			kind: "desktop-entry",
			path: entryPath,
			contents: desktopEntry(linuxExe, null),
		});
		const theirs = "[Desktop Entry]\nExec=/opt/prismalens/prismalens\n";
		expect(planLauncher(env("linux", { [entryPath]: theirs }), noShortcut)).toEqual({
			kind: "none",
			reason: `${entryPath} isn't ours`,
		});
	});

	it("leaves the installer's entry to an installed copy that still exists", () => {
		const installed = "/home/ada/.local/share/prismalens/desktop/app/prismalens";
		const files = { [entryPath]: desktopEntry(installed, null), [installed]: "" };
		expect(planLauncher(env("linux", files), noShortcut)).toEqual({
			kind: "none",
			reason: `${entryPath} opens ${installed}`,
		});
	});

	it("leaves the installer's /bin/sh launch entry alone when its launch script exists", () => {
		const launch = "/home/ada/.local/share/prismalens/desktop/launch";
		const entry = `[Desktop Entry]\nExec=/bin/sh "${launch}"\nX-PrismaLens-Installer=true\n`;
		expect(planLauncher(env("linux", { [entryPath]: entry, [launch]: "" }), noShortcut)).toEqual({
			kind: "none",
			reason: `${entryPath} opens ${launch}`,
		});
	});
});

describe("planLauncher on macOS", () => {
	const exe = (dir: string) => `${dir}/PrismaLens.app/Contents/MacOS/PrismaLens`;

	it("offers the move from Downloads", () => {
		expect(planLauncher(env("darwin", {}, { execPath: exe("/Users/ada/Downloads/mac-arm64") }), noShortcut)).toEqual({
			kind: "offer-move",
		});
	});

	it.each(["/Applications", "/home/ada/Applications"])("stays quiet in %s", (dir) => {
		expect(planLauncher(env("darwin", {}, { execPath: exe(dir) }), noShortcut)).toEqual({
			kind: "none",
			reason: "in Applications",
		});
	});
});

describe("readAppStamp", () => {
	const resources = "/app/resources";
	const stampFile = join(resources, "app-owner.json");
	const stampOf = (text: string) => readAppStamp(resources, () => text);

	it.each(["zip", "nsis", "dmg", "deb"] as const)('reads the kind of exactly {"kind":"%s"} from resources/app-owner.json', (kind) => {
		const reads: string[] = [];
		const stamp = readAppStamp(resources, (path) => {
			reads.push(path);
			return JSON.stringify({ kind });
		});
		expect([stamp, reads]).toEqual([kind, [stampFile]]);
	});

	it.each([
		["a file that is not JSON", "kind=zip"],
		["an empty file", ""],
		["an extra key beside a valid kind", '{"kind":"zip","owner":"me"}'],
		["an unknown kind", '{"kind":"exe"}'],
		["a kind in another case", '{"kind":"ZIP"}'],
		["a kind that is not a string", '{"kind":1}'],
		["no kind", "{}"],
		["a different key", '{"owner":"zip"}'],
		["an array", '["zip"]'],
		["null", "null"],
		["a bare string", '"zip"'],
	])("returns null for %s", (_, text) => {
		expect(stampOf(text)).toBeNull();
	});

	it("returns null when the file is missing, and reads a real file from the folder when given no reader", () => {
		expect(
			readAppStamp(resources, () => {
				throw new Error("ENOENT");
			}),
		).toBeNull();
		const dir = mkdtempSync(join(tmpdir(), "stamp-"));
		expect(readAppStamp(dir)).toBeNull();
		writeFileSync(join(dir, "app-owner.json"), '{"kind":"deb"}');
		expect(readAppStamp(dir)).toBe("deb");
		writeFileSync(join(dir, "app-owner.json"), '{"kind":"deb","x":1}');
		expect(readAppStamp(dir)).toBeNull();
	});
});

describe("planLauncher for a native package's copy", () => {
	const owns = (kind: AppStamp) => ({ kind: "none", reason: `the ${kind} package owns this copy's launcher` });
	const other = "C:\\Users\\ada\\AppData\\Local\\prismalens\\desktop\\0.5.7\\PrismaLens.exe";

	it("gives none with the package's reason on Windows for an nsis copy with no shortcut, a stale one and one opening another live copy", () => {
		const stale = { [lnk]: "" };
		const live = { [lnk]: "", [other]: "" };
		expect([
			planLauncher(env("win32", {}, { stamp: "nsis" }), noShortcut),
			planLauncher(env("win32", stale, { stamp: "nsis" }), shortcutTo({ target: "C:\\gone\\PrismaLens.exe" })),
			planLauncher(env("win32", live, { stamp: "nsis" }), shortcutTo({ target: other })),
		]).toEqual([owns("nsis"), owns("nsis"), owns("nsis")]);
	});

	it("gives none with the package's reason on Linux for a deb copy with no entry, a stale entry and one opening another live copy", () => {
		const installed = "/home/ada/.local/share/prismalens/desktop/app/prismalens";
		expect([
			planLauncher(env("linux", {}, { stamp: "deb" }), noShortcut),
			planLauncher(env("linux", { [entryPath]: desktopEntry("/gone/prismalens", null) }, { stamp: "deb" }), noShortcut),
			planLauncher(env("linux", { [entryPath]: desktopEntry(installed, null), [installed]: "" }, { stamp: "deb" }), noShortcut),
		]).toEqual([owns("deb"), owns("deb"), owns("deb")]);
	});

	it("decides before any other check, so an nsis or deb stamp wins on any platform, under a Scoop path and with a path no entry can hold", () => {
		const scoopExe = String.raw`C:\Users\ada\scoop\apps\prismalens-app\current\PrismaLens.exe`;
		expect([
			planLauncher(env("darwin", {}, { stamp: "deb" }), noShortcut),
			planLauncher(env("win32", {}, { stamp: "nsis", execPath: scoopExe }), noShortcut),
			planLauncher(env("linux", {}, { stamp: "nsis", execPath: "/home/ada/a=b/prismalens" }), noShortcut),
		]).toEqual([owns("deb"), owns("nsis"), owns("nsis")]);
	});

	it("keeps today's plans for a zip stamp, an absent stamp and a dmg: a shortcut, an entry, and the offer to move from /Volumes", () => {
		for (const stamp of ["zip", null] as const) {
			expect(planLauncher(env("win32", {}, { stamp }), noShortcut)).toEqual({
				kind: "shortcut",
				path: lnk,
				operation: "create",
				options: winOptions,
			});
			expect(planLauncher(env("linux", {}, { stamp }), noShortcut)).toEqual({
				kind: "desktop-entry",
				path: entryPath,
				contents: desktopEntry(linuxExe, null),
			});
		}
		const mounted = "/Volumes/PrismaLens/PrismaLens.app/Contents/MacOS/PrismaLens";
		expect(planLauncher(env("darwin", {}, { stamp: "dmg", execPath: mounted }), noShortcut)).toEqual({ kind: "offer-move" });
		expect(planLauncher(env("darwin", {}, { stamp: "dmg", execPath: "/Applications/PrismaLens.app/Contents/MacOS/PrismaLens" }), noShortcut)).toEqual({
			kind: "none",
			reason: "in Applications",
		});
	});
});

describe("planLauncher beside a package manager or a launcher it can't read", () => {
	it("adds no shortcut for Scoop's copy at any Scoop root, and leaves a shortcut it can't read", () => {
		const scoopExe = String.raw`C:\Users\ada\scoop\apps\prismalens-app\current\PrismaLens.exe`;
		expect(planLauncher(env("win32", {}, { execPath: scoopExe }), noShortcut)).toEqual({
			kind: "none",
			reason: "Scoop's shortcut opens this copy",
		});
		const customRoot = String.raw`D:\Tools\Store\apps\prismalens-app\0.5.6\PrismaLens.exe`;
		expect(planLauncher(env("win32", {}, { execPath: customRoot }), noShortcut)).toEqual({
			kind: "none",
			reason: "Scoop's shortcut opens this copy",
		});
		const nightly = String.raw`D:\Tools\Store\apps\prismalens-app-nightly\current\PrismaLens.exe`;
		expect(planLauncher(env("win32", {}, { execPath: nightly }), noShortcut)).toEqual({
			kind: "none",
			reason: "Scoop's shortcut opens this copy",
		});
		expect(planLauncher(env("win32", { [lnk]: "" }), noShortcut)).toEqual({
			kind: "none",
			reason: `${lnk} can't be read`,
		});
	});

	it("adds an entry that opens the persistent AppImage without a mounted icon", () => {
		const executable = "/home/ada/Downloads/PrismaLens.AppImage";
		expect(planLauncher(env("linux", { [linuxIcon]: "" }, { execPath: executable, stamp: "appimage" }), noShortcut)).toEqual({
			kind: "desktop-entry",
			path: entryPath,
			contents: desktopEntry(executable, null),
		});
	});

	it("leaves a symlinked desktop entry alone, even one carrying the marker", () => {
		const linked = env("linux", { [entryPath]: desktopEntry("/gone/prismalens", null) }, { isLink: (p) => p === entryPath });
		expect(planLauncher(linked, noShortcut)).toEqual({ kind: "none", reason: `${entryPath} isn't ours` });
	});

	it("leaves a desktop entry that exists but can't be read", () => {
		const unreadable = env("linux", { [entryPath]: "" }, { readText: () => null });
		expect(planLauncher(unreadable, noShortcut)).toEqual({ kind: "none", reason: `${entryPath} can't be read` });
	});

	it("leaves a marked entry whose program is found on PATH", () => {
		const onPath = env("linux", { [entryPath]: `[Desktop Entry]\nExec=prismalens\n${DESKTOP_ENTRY_MARKER}\n` });
		expect(planLauncher(onPath, noShortcut)).toEqual({ kind: "none", reason: `${entryPath} opens prismalens from PATH` });
	});

	it("writes no entry for a path with a line break, which an entry can't hold", () => {
		const broken = env("linux", {}, { execPath: "/home/ada/a\nb/prismalens" });
		expect(planLauncher(broken, noShortcut)).toEqual({
			kind: "none",
			reason: "/home/ada/a\nb/prismalens has a line break, which a desktop entry can't hold",
			notice:
				"PrismaLens can't add itself to your app menu: its folder's path has a line break, which a menu entry can't hold. Move the app to a folder without one to get its menu entry.",
		});
	});

	it("writes no entry for a path with an =, which env treats as an assignment", () => {
		const eq = env("linux", {}, { execPath: "/home/ada/a=b/prismalens" });
		expect(planLauncher(eq, noShortcut)).toEqual({
			kind: "none",
			reason: "/home/ada/a=b/prismalens has an =, which a desktop entry's program path can't hold",
			notice:
				"PrismaLens can't add itself to your app menu: its folder's path has an =, which a menu entry's program path can't hold. Move the app to a folder without one to get its menu entry.",
		});
	});
});

describe("desktopEntry escaping", () => {
	it("writes Exec through env with the spec's escapes, and reads the same path back", () => {
		const odd = '/home/ada/100%QA/a b/x"y$z/prismalens';
		expect(desktopEntry(odd, null)).toContain(String.raw`Exec=env "/home/ada/100%%QA/a b/x\\"y\\$z/prismalens"`);
		expect(desktopEntryExec(desktopEntry(odd, null))).toBe(odd);
	});
});

describe("desktopEntryExec", () => {
	it("reads a quoted path with spaces and an unquoted one with arguments", () => {
		expect(desktopEntryExec('[Desktop Entry]\nExec="/a b/prismalens" %U\n')).toBe("/a b/prismalens");
		expect(desktopEntryExec("[Desktop Entry]\nExec=/opt/pl/prismalens --x\n")).toBe("/opt/pl/prismalens");
		expect(desktopEntryExec("[Desktop Entry]\nName=x\n")).toBe(null);
	});
	it("reads past the env or /bin/sh that runs the program", () => {
		expect(desktopEntryExec('[Desktop Entry]\nExec=/bin/sh "/h/a b/launch"\n')).toBe("/h/a b/launch");
		expect(desktopEntryExec('[Desktop Entry]\nExec=env "/h/100%%/prismalens"\n')).toBe("/h/100%/prismalens");
	});
});

describe("receiptPaths", () => {
	it("adds the receipt of the data root an installed copy sits in, for a root given only to the installer", () => {
		expect(receiptPaths("linux", "/srv/pl/desktop/app/prismalens", "/home/ada/.local/share/prismalens")).toEqual([
			"/home/ada/.local/share/prismalens/receipt",
			"/srv/pl/receipt",
		]);
		expect(receiptPaths("win32", "D:\\pl\\desktop\\0.5.7\\PrismaLens.exe", "C:\\Users\\ada\\AppData\\Local\\prismalens")).toEqual([
			"C:\\Users\\ada\\AppData\\Local\\prismalens\\receipt",
			"D:\\pl\\receipt",
		]);
	});

	it("is the default receipt alone for a copy outside a data root, and on macOS", () => {
		expect(receiptPaths("linux", "/home/ada/Downloads/PrismaLens/prismalens", "/d")).toEqual(["/d/receipt"]);
		expect(receiptPaths("linux", "/d/desktop/app/prismalens", "/d")).toEqual(["/d/receipt"]);
		expect(receiptPaths("darwin", "/Users/ada/Applications/PrismaLens.app/Contents/MacOS/PrismaLens", "/d")).toEqual([
			"/d/receipt",
		]);
	});
});

describe("installedByInstaller", () => {
	const receipt = (app: string) => `version=0.5.7\nchannel=installer\ndesktop=1\ndesktop_app=${app}\ndesktop_app_id=abc123\n`;
	const marked = () => "abc123";
	const winApp = "C:\\Users\\ada\\AppData\\Local\\prismalens\\desktop\\0.5.7\\PrismaLens.exe";
	const linuxApp = "/home/ada/.local/share/prismalens/desktop/app";
	const macApp = "/Users/ada/Applications/PrismaLens.app";

	it("is the installer's copy where its receipt names the app this copy runs from", () => {
		expect(installedByInstaller({ platform: "win32", execPath: winApp.toLowerCase(), receipt: receipt(winApp), installId: marked })).toBe(true);
		expect(installedByInstaller({ platform: "linux", execPath: `${linuxApp}/prismalens`, receipt: receipt(linuxApp), installId: marked })).toBe(true);
		expect(
			installedByInstaller({ platform: "darwin", execPath: `${macApp}/Contents/MacOS/PrismaLens`, receipt: receipt(macApp), installId: marked }),
		).toBe(true);
	});

	it("compares canonical paths, so a symlinked home still matches", () => {
		const realpath = (p: string) => p.replace(/^\/home\//, "/var/home/");
		expect(
			installedByInstaller({
				platform: "linux",
				execPath: "/var/home/ada/.local/share/prismalens/desktop/app/prismalens",
				receipt: receipt(linuxApp),
				installId: marked,
				realpath,
			}),
		).toBe(true);
	});

	it("is not for another app put in the installer's place: it doesn't carry the receipt's ID", () => {
		const execPath = `${macApp}/Contents/MacOS/PrismaLens`;
		expect(installedByInstaller({ platform: "darwin", execPath, receipt: receipt(macApp), installId: () => null })).toBe(false);
		expect(installedByInstaller({ platform: "darwin", execPath, receipt: receipt(macApp), installId: () => "other" })).toBe(false);
		const noId = receipt(macApp).replace("desktop_app_id=abc123\n", "");
		expect(installedByInstaller({ platform: "darwin", execPath, receipt: noId, installId: marked })).toBe(false);
	});

	it("is not for a copy the receipt doesn't name, even where desktop=1 and the path is the usual one", () => {
		expect(
			installedByInstaller({
				platform: "darwin",
				execPath: `${macApp}/Contents/MacOS/PrismaLens`,
				receipt: "version=0.5.7\ndesktop=1\n",
			}),
		).toBe(false);
		expect(
			installedByInstaller({ platform: "linux", execPath: "/home/ada/Downloads/linux-unpacked/prismalens", receipt: receipt(linuxApp), installId: marked }),
		).toBe(false);
		expect(
			installedByInstaller({ platform: "linux", execPath: `${linuxApp}-other/prismalens`, receipt: receipt(linuxApp), installId: marked }),
		).toBe(false);
		expect(
			installedByInstaller({
				platform: "linux",
				execPath: `${linuxApp}/prismalens`,
				receipt: receipt(linuxApp).replace("desktop=1", "desktop=0"),
				installId: marked,
			}),
		).toBe(false);
		expect(installedByInstaller({ platform: "linux", execPath: `${linuxApp}/prismalens`, receipt: null, installId: marked })).toBe(false);
	});
});

describe("launcherIo", () => {
	it("shows a plan's notice in Electron's message box, titled, through applyLauncherPlan", async () => {
		const shown: { title: string; message: string }[] = [];
		const io = launcherIo(
			{
				dialog: { showMessageBox: async (options) => void shown.push(options) },
				shell: { writeShortcutLink: () => true },
			},
			"PrismaLens",
		);
		await applyLauncherPlan({ kind: "none", reason: "a line break", notice: "Move the app." }, io);
		expect(shown).toEqual([{ title: "PrismaLens", message: "Move the app." }]);
	});

	it("throws with the shortcut's path when Electron can't write it", () => {
		const io = launcherIo(
			{ dialog: { showMessageBox: async () => undefined }, shell: { writeShortcutLink: () => false } },
			"PrismaLens",
		);
		expect(() => io.writeShortcut(lnk, "create", winOptions)).toThrow(
			`couldn't write the Start menu shortcut ${lnk}`,
		);
	});
});

describe("applyLauncherPlan", () => {
	const io = () => {
		const calls: string[] = [];
		return {
			calls,
			io: {
				notify: async (m: string) => void calls.push(`notify ${m}`),
				warn: (m: string) => void calls.push(`warn ${m}`),
				mkdir: (d: string) => void calls.push(`mkdir ${d}`),
				writeShortcut: (p: string, op: string) => void calls.push(`shortcut ${op} ${p}`),
				writeFile: (p: string, contents: string) => void calls.push(`write ${p}: ${contents}`),
			},
		};
	};

	it("shows the plan's notice to the user, and logs why", async () => {
		const { calls, io: sink } = io();
		await applyLauncherPlan({ kind: "none", reason: "a line break", notice: "Move the app." }, sink);
		expect(calls).toEqual(["warn launcher: a line break", "notify Move the app."]);
	});

	it("does nothing visible for a plan without a notice, and writes the entry a plan asks for, contents and all", async () => {
		const { calls, io: sink } = io();
		await applyLauncherPlan({ kind: "none", reason: "up to date" }, sink);
		await applyLauncherPlan(
			{ kind: "desktop-entry", path: "/x/applications/prismalens.desktop", contents: "[Desktop Entry]\nName=PrismaLens\n" },
			sink,
		);
		expect(calls).toEqual([
			"mkdir /x/applications",
			"write /x/applications/prismalens.desktop: [Desktop Entry]\nName=PrismaLens\n",
		]);
	});
});

// CI's Linux leg installs gio; elsewhere on Linux it runs only where gio is installed.
const gio = spawnSync("gio", ["version"]).status === 0;
describe.skipIf(process.platform !== "linux" || (!gio && !process.env.CI))("desktopEntry under GLib (Linux only)", () => {
	it("launches a program whose path has %, quotes, $ and a backslash", async () => {
		expect(gio, "gio (libglib2.0-bin) is installed").toBe(true);
		const dir = join(mkdtempSync(join(tmpdir(), "entry-")), 'a 100% "q" $x \\b');
		mkdirSync(dir, { recursive: true });
		const program = join(dir, "prismalens");
		writeFileSync(program, '#!/bin/sh\n: >"$(dirname "$0")/launched"\n', { mode: 0o755 });
		const entry = join(dir, "prismalens.desktop");
		writeFileSync(entry, desktopEntry(program, null));
		expect(spawnSync("gio", ["launch", entry]).status).toBe(0);
		for (let i = 0; i < 50 && !existsSync(join(dir, "launched")); i++) await new Promise((r) => setTimeout(r, 100));
		expect(existsSync(join(dir, "launched"))).toBe(true);
	});
});
