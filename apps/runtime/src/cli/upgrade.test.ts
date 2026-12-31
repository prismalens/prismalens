// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import {
	installerArgv,
	nightlyBlockedBy,
	nightlyBlockedText,
	readUpdateChannel,
	writeUpdateChannel,
} from "../host/config/index.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	allowDowngrade,
	commandVersion,
	pinnedVersionValid,
	launcherInfo,
	launcherSteps,
	rollbackSteps,
	runSteps,
	settleUpgradeTrial,
	STEP_TIMEOUT_MS,
	resolveUpdateChannel,
	appPackageInstalled,
	desktopAppHint,
	desktopRollbackNote,
	upgradeArgv,
	upgradeEnv,
} from "./upgrade.js";
import { commitUpdate, readOutcome, switchInstallerRuntime, type TrialDeps, takeSnapshot } from "./upgrade-trial.js";

describe("launcherSteps (#717)", () => {
	const info = { node: "/n/node", launcher: "/usr/local/bin/pl", version: "0.5.6" };
	const sw = (...a: string[]) => ["/n/node", "/usr/local/bin/pl", "--launcher-switch", ...a, "--home", "/w"];
	it("switches to a nightly through the launcher alone", () => {
		expect(launcherSteps(info, "0.5.7-nightly.20261117.3", "/w", "linux")).toEqual({
			steps: [sw("nightly", "--version", "0.5.7-nightly.20261117.3")],
			undo: [],
		});
	});
	it("goes back to the launcher's own stable without npm, also when a stable overtook the nightly", () => {
		expect(launcherSteps(info, "0.5.6", "/w", "linux")).toEqual({ steps: [sw("stable")], undo: [] });
	});
	it("installs the requested stable's launcher first, newer or older, and undoes it if the switch fails", () => {
		for (const target of ["0.5.7", "0.5.5"])
			expect(launcherSteps(info, target, "/w", "linux")).toEqual({
				steps: [["npm", "install", "-g", `prismalens@${target}`], sw("stable")],
				undo: [["npm", "install", "-g", "prismalens@0.5.6"]],
			});
	});
});

describe("rollbackSteps, marked --restore (#717, #1239)", () => {
	const info = { node: "/n/node", launcher: "/usr/local/bin/pl", version: "0.5.7" };
	const sw = (...a: string[]) => ["/n/node", "/usr/local/bin/pl", "--launcher-switch", ...a, "--restore", "--home", "/w"];
	const trial = { from: "0.5.6", to: "0.5.7", channel: "npm", startedAt: "t" };
	it("puts back the recorded stable runtime: its launcher first, never the shared previous", () => {
		const steps = rollbackSteps(
			info,
			{ ...trial, runtime: { channel: "stable", version: "0.5.6", launcher: "0.5.6" } },
			"/w",
			"linux",
		);
		expect(steps).toEqual([["npm", "install", "-g", "prismalens@0.5.6"], sw("stable")]);
	});
	it("puts back the recorded nightly by its version, with no npm step for a nightly trial", () => {
		const steps = rollbackSteps(
			info,
			{
				...trial,
				from: "0.5.7-nightly.20261117.3",
				to: "0.5.7-nightly.20261118.4",
				runtime: { channel: "nightly", version: "0.5.7-nightly.20261117.3", launcher: "0.5.6" },
			},
			"/w",
			"linux",
		);
		expect(steps).toEqual([sw("nightly", "--version", "0.5.7-nightly.20261117.3")]);
	});
	it("puts back the recorded stable when a pruned nightly's fallback ran a stable other than the launcher's own", () => {
		// Launcher 0.5.6 fell back to the previous stable 0.5.5 (cr-4602067336 in scripts/launcher/runtime.test.mjs).
		const fallback = { channel: "stable" as const, version: "0.5.5", launcher: "0.5.6" };
		const info6 = { ...info, version: "0.5.6" };
		for (const to of ["0.5.7-nightly.20261118.4", "0.5.7"])
			expect(rollbackSteps(info6, { ...trial, from: "0.5.5", to, runtime: fallback }, "/w", "linux")).toEqual([
				["npm", "install", "-g", "prismalens@0.5.5"],
				sw("stable"),
			]);
	});
	it("reinstalls npm's own package for a trial 0.5.1-0.5.5 left, which ran no launcher, never the shared previous", () => {
		const left = { from: "0.5.5", to: "0.5.6", channel: "npm", startedAt: "t" };
		expect(rollbackSteps(info, left, "/w", "linux")).toEqual([["npm", "install", "-g", "prismalens@0.5.5"]]);
	});
});

describe("runSteps (#717)", () => {
	it("stops at the failing step, runs the undo and names what failed", () => {
		const ran: string[] = [];
		const spawn = (argv: string[]) => {
			ran.push(argv.join(" "));
			return argv.includes("--launcher-switch")
				? { status: 1, signal: null }
				: { status: 0, signal: null };
		};
		const r = runSteps([["npm", "install", "-g", "prismalens@0.5.7"], ["n", "l", "--launcher-switch", "stable"]], [["npm", "install", "-g", "prismalens@0.5.6"]], spawn);
		expect(r).toEqual({ ok: false, failed: "n l --launcher-switch stable (exited 1)", undone: true });
		expect(ran).toEqual(["npm install -g prismalens@0.5.7", "n l --launcher-switch stable", "npm install -g prismalens@0.5.6"]);
	});
	it("reports a step killed at its deadline", () => {
		const r = runSteps([["slow"]], [], () => ({ status: null, signal: "SIGTERM", error: new Error("spawnSync slow ETIMEDOUT") }));
		expect(r).toEqual({ ok: false, failed: "slow (spawnSync slow ETIMEDOUT)", undone: true });
		expect(STEP_TIMEOUT_MS).toBe(20 * 60 * 1000);
	});
	it("is ok when every step exits 0", () => {
		expect(runSteps([["a"], ["b"]], [["undo"]], () => ({ status: 0 }))).toEqual({ ok: true });
	});
});

describe("launcherInfo", () => {
	it("is null outside the launcher", () => {
		expect(launcherInfo({})).toBeNull();
		expect(launcherInfo({ PRISMALENS_LAUNCHER: "/l", PRISMALENS_LAUNCHER_NODE: "/n", PRISMALENS_LAUNCHER_VERSION: "0.5.6" })).toEqual({ launcher: "/l", node: "/n", version: "0.5.6" });
	});
});

describe("upgradeArgv", () => {
	it("runs each channel's own upgrade", () => {
		expect(upgradeArgv("npm", "0.5.1", "linux")).toEqual(["npm", "install", "-g", "prismalens@0.5.1"]);
		expect(upgradeArgv("installer", "0.5.1", "darwin")).toEqual(installerArgv("0.5.1", "darwin"));
		const root = process.env.SystemRoot;
		const installed = root && win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		const powershell = installed && process.platform === "win32" && existsSync(installed) ? installed : "powershell.exe";
		expect(upgradeArgv("installer", "0.5.1", "win32")?.[0]).toBe(powershell);
		expect(upgradeArgv("homebrew", "0.5.1", "darwin")).toEqual(["brew", "upgrade", "prismalens"]);
		expect(upgradeArgv("scoop", "0.5.1", "win32")).toEqual(["scoop", "update", "prismalens"]);
	});
	it("leaves the desktop app to its download", () => {
		expect(upgradeArgv("electron", "0.5.1", "darwin")).toBe(null);
	});
	it("upgrades the app's own Homebrew or Scoop package with the CLI when it is installed", () => {
		expect(upgradeArgv("homebrew", "0.5.1", "darwin", true)).toEqual(["brew", "upgrade", "prismalens", "prismalens-app"]);
		expect(upgradeArgv("scoop", "0.5.1", "win32", true)).toEqual([
			"scoop",
			"update",
			"prismalens",
			"prismalens-app",
		]);
	});
 it("upgrades the nightly CLI and nightly desktop package through their manager", () => {
  const version = "0.5.11-nightly.20261207.1";
  expect(upgradeArgv("homebrew", version, "darwin", true)).toEqual([
   "brew", "upgrade", "prismalens-nightly", "prismalens-app@nightly",
  ]);
  expect(upgradeArgv("scoop", version, "win32", true)).toEqual([
   "scoop", "update", "prismalens-nightly", "prismalens-app-nightly",
  ]);
 });

});

describe("appPackageInstalled", () => {
	const brewNode = "/opt/homebrew/Cellar/prismalens/0.5.1/libexec/node/bin/node";
	const scoopNode = "C:\\Users\\ada\\scoop\\apps\\prismalens\\current\\node\\node.exe";

	it("finds the cask in the Caskroom beside Homebrew's Cellar", () => {
		const seen: string[] = [];
		const found = appPackageInstalled("homebrew", brewNode, (p) => (seen.push(p), true));
		expect(found).toBe(true);
		expect(seen).toEqual(["/opt/homebrew/Caskroom/prismalens-app"]);
		expect(appPackageInstalled("homebrew", brewNode, () => false)).toBe(false);
	});

	it("finds Scoop's app beside the CLI's, and nothing for other channels", () => {
		const seen: string[] = [];
		expect(appPackageInstalled("scoop", scoopNode, (p) => (seen.push(p), true))).toBe(true);
		expect(seen.map((p) => p.replaceAll("\\", "/"))).toEqual(["C:/Users/ada/scoop/apps/prismalens-app"]);
		expect(appPackageInstalled("installer", "/home/ada/.local/share/prismalens/runtime/0.5.1/node/bin/node", () => true)).toBe(false);
	});

	it("finds the nightly Scoop app from a mixed-case installed CLI path", () => {
		const seen: string[] = [];
		const nightly = scoopNode.replace("prismalens", "PrismaLens-Nightly");
		expect(appPackageInstalled("scoop", nightly, (p) => (seen.push(p), true))).toBe(true);
		expect(seen.map((p) => p.replaceAll("\\", "/"))).toEqual(["C:/Users/ada/scoop/apps/prismalens-app-nightly"]);
	});
});

describe("upgradeEnv (#965)", () => {
	it("on Windows drops PSModulePath, in any case, keeps the rest and has cmd.exe look on PATH only", () => {
		const env = { PSModulePath: "C:\pwsh7\Modules", Path: "C:\bin", psmodulepath: "x" };
		expect(upgradeEnv(env, "win32")).toEqual({ Path: "C:\bin", NoDefaultCurrentDirectoryInExePath: "1" });
	});
	it("leaves the env alone elsewhere", () => {
		const env = { PSModulePath: "/opt/microsoft/powershell/Modules", PATH: "/bin" };
		expect(upgradeEnv(env, "linux")).toBe(env);
	});
});

describe("pinnedVersionValid", () => {
	it.each([
		["0.5.4", "0.5.4"],
		["v0.9.0", "0.9.0"],
		["0.5.4-nightly.20261111.7", "0.5.4-nightly.20261111.7"],
	])("reads %s as %s, whatever the channel", (raw, version) => {
		expect(pinnedVersionValid(raw)).toBe(version);
	});

	it.each([
		"0.09.1",
		"0.9.1-nightly.20990101.01",
		"0.5.4-nightly.01",
		"0.9.1-rc.1",
		"vv0.9.0",
		"latest",
	])("refuses %s", (raw) => {
		expect(pinnedVersionValid(raw)).toBe(null);
	});
});

describe("allowDowngrade (#1239)", () => {
	it("is on for PRISMALENS_ALLOW_DOWNGRADE=1 only", () => {
		expect(allowDowngrade({ PRISMALENS_ALLOW_DOWNGRADE: "1" })).toBe(true);
		expect(allowDowngrade({ PRISMALENS_ALLOW_DOWNGRADE: "0" })).toBe(false);
		expect(allowDowngrade({ PRISMALENS_ALLOW_DOWNGRADE: "true" })).toBe(false);
		expect(allowDowngrade({})).toBe(false);
	});
});

describe("resolveUpdateChannel", () => {
	const realConfig = {
		readUpdateChannel,
		writeUpdateChannel,
		nightlyBlockedBy,
		nightlyBlockedText,
	};

	it("requested nightly on npm sets nightly, saves to workspace file, and returns note", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const res = resolveUpdateChannel(realConfig, workspace, "npm", "nightly", {});
			expect(res).toEqual({
				channel: "nightly",
				note: "Release channel set to nightly.",
			});
			expect(readUpdateChannel(workspace, {})).toBe("nightly");
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("requested nightly on the installer saves the preference", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const res = resolveUpdateChannel(realConfig, workspace, "installer", "nightly", {});
			expect(res).toEqual({
				channel: "nightly",
				note: "Release channel set to nightly.",
			});
			expect(readUpdateChannel(workspace, {})).toBe("nightly");
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("requested beta returns error", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const res = resolveUpdateChannel(realConfig, workspace, "npm", "beta", {});
			expect(res).toEqual({ error: '--channel takes stable or nightly, not "beta".' });
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("requested stable with env PRISMALENS_UPDATE_CHANNEL=nightly on npm returns channel nightly with override note", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const env = { PRISMALENS_UPDATE_CHANNEL: "nightly" };
			const res = resolveUpdateChannel(realConfig, workspace, "npm", "stable", env);
			expect(res).toEqual({
				channel: "nightly",
				note: "Release channel saved as stable, but PRISMALENS_UPDATE_CHANNEL=nightly overrides it while it is set.",
			});
			// It was written as stable in the workspace file
			expect(readUpdateChannel(workspace, {})).toBe("stable");
			expect(readUpdateChannel(workspace, env)).toBe("nightly");
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("requested stable with env PRISMALENS_UPDATE_CHANNEL=nightly on the installer follows nightly and reports the override", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const env = { PRISMALENS_UPDATE_CHANNEL: "nightly" };
			const res = resolveUpdateChannel(realConfig, workspace, "installer", "stable", env);
			expect(res).toEqual({
				channel: "nightly",
				note: "Release channel saved as stable, but PRISMALENS_UPDATE_CHANNEL=nightly overrides it while it is set.",
			});
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("Homebrew follows a saved nightly preference", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			writeUpdateChannel(workspace, "nightly");
			const res = resolveUpdateChannel(realConfig, workspace, "homebrew", undefined, {});
			expect(res).toEqual({ channel: "nightly" });
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});

	it("no request, nothing saved returns channel stable with no note key", () => {
		const workspace = mkdtempSync(join(tmpdir(), "pl-chan-"));
		try {
			const res = resolveUpdateChannel(realConfig, workspace, "npm", undefined, {});
			expect(res).toEqual({ channel: "stable" });
			expect("note" in res).toBe(false);
		} finally {
			rmSync(workspace, { recursive: true, force: true });
		}
	});
});

describe("commandVersion", () => {
	it("names the resolved target on npm, so a nightly install offered stable is told that exact version", () => {
		expect(commandVersion("npm", null, "0.5.5")).toBe("0.5.5");
		expect(commandVersion("npm", "0.5.4-nightly.20261111.7", "0.5.4-nightly.20261111.7")).toBe(
			"0.5.4-nightly.20261111.7",
		);
	});

	it("names no version for an unpinned non-npm upgrade, and the pin when there is one", () => {
		expect(commandVersion("homebrew", null, "0.5.5")).toBe(undefined);
		expect(commandVersion("installer", "0.5.5", "0.5.5")).toBe("0.5.5");
	});
});

describe("desktopAppHint", () => {
	const rerun = "curl -fsSL https://prismalens.io/install.sh | sh";
	it("names the installer rerun when the receipt says nothing of the app", () => {
		const hint = `The desktop app isn't installed beside this copy. To add it, run the installer again: ${rerun}`;
		expect(desktopAppHint("version=0.5.6\r\nchannel=installer\r\n", rerun)).toBe(hint);
		expect(desktopAppHint("version=0.5.6\nchannel=installer\n", rerun)).toBe(hint);
	});
	it("stays quiet once the app is installed or was declined, and without a receipt", () => {
		expect(desktopAppHint("version=0.5.7\r\ndesktop=1\r\n", rerun)).toBe(null);
		expect(desktopAppHint("version=0.5.7\ndesktop=0\n", rerun)).toBe(null);
		expect(desktopAppHint(null, rerun)).toBe(null);
	});
	const noCopy = "version=0.5.7\ndesktop=1\ndesktop_app=\ndesktop_version=\n";
	const noCopyCrlf = noCopy.replaceAll("\n", "\r\n");
	it.each([
		{ form: "LF, no skip key", receipt: noCopy, there: true },
		{ form: "LF, no skip key", receipt: noCopy, there: false },
		{ form: "CRLF, no skip key", receipt: noCopyCrlf, there: true },
		{ form: "CRLF, no skip key", receipt: noCopyCrlf, there: false },
		{ form: "LF, empty skip", receipt: `${noCopy}desktop_skip=\n`, there: true },
		{ form: "CRLF, empty skip", receipt: `${noCopyCrlf}desktop_skip=\r\n`, there: true },
	])(
		"says to run the installer again when the receipt wants the app but records no copy and no skip ($form, path exists: $there)",
		({ receipt, there }) => {
			expect(desktopAppHint(receipt, rerun, () => there)).toBe(
				`The desktop app isn't installed beside this copy. To add it, run the installer again: ${rerun}`,
			);
		},
	);
	// A receipt as the installer writes it after a skip: desktop= stays empty unless the user asked.
	const skipped = (skip: string, desktop: string, eol: string) =>
		["version=0.5.7", `desktop=${desktop}`, "desktop_app=", "desktop_version=", `desktop_skip=${skip}`, ""].join(eol);
	it.each([
		{ form: "desktop= empty, LF", desktop: "", eol: "\n", skip: "this is CI" },
		{ form: "desktop=1, CRLF", desktop: "1", eol: "\r\n", skip: "Scoop's prismalens-app is installed; it upgrades with scoop update" },
		{ form: "desktop= empty, CRLF", desktop: "", eol: "\r\n", skip: "no display (DISPLAY and WAYLAND_DISPLAY are unset)" },
		{
			form: "desktop=1, LF",
			desktop: "1",
			eol: "\n",
			skip: "/home/ada/.local/share/applications/prismalens.desktop opens another copy of PrismaLens, not the installer's; it was left as it is",
		},
		{ form: "a reason holding an =, LF", desktop: "1", eol: "\n", skip: "/home/ada/a=b has an =, which a menu entry's program path can't hold" },
	])("names the recorded skip, then the rerun, when the receipt records no copy ($form)", ({ desktop, eol, skip }) => {
		expect(desktopAppHint(skipped(skip, desktop, eol), rerun, () => false)).toBe(
			`The last installer run skipped the desktop app: ${skip}. If that has changed, run the installer again: ${rerun}`,
		);
	});
	it("names the recorded skip when a desktop=1 receipt has no desktop_app key", () => {
		const receipt = "version=0.5.7\ndesktop=1\ndesktop_skip=this is CI\n";
		expect(desktopAppHint(receipt, rerun)).toBe(
			`The last installer run skipped the desktop app: this is CI. If that has changed, run the installer again: ${rerun}`,
		);
	});
	it("stays quiet about a recorded skip once the app was declined", () => {
		expect(desktopAppHint(skipped("this is CI", "0", "\n"), rerun)).toBe(null);
	});
	it("still says the recorded app is older, or gone, when a later run skipped it", () => {
		const receipt = "version=0.5.7\ndesktop=1\ndesktop_app=/h/app\ndesktop_version=0.5.6\ndesktop_skip=this is CI\n";
		expect(desktopAppHint(receipt, rerun, () => true)).toBe(
			`The desktop app is still 0.5.6 beside PrismaLens 0.5.7. To update it, quit it and run the installer again: ${rerun}`,
		);
		expect(desktopAppHint(receipt, rerun, () => false)).toBe(
			`The desktop app isn't at /h/app any more. To put it back, run the installer again: ${rerun}`,
		);
	});
	it("says when the app the installer recorded is older than the CLI, or gone", () => {
		const there = () => true;
		const gone = () => false;
		const stale = "version=0.5.7\ndesktop=1\ndesktop_app=/h/app\ndesktop_version=0.5.6\n";
		expect(desktopAppHint(stale, rerun, there)).toBe(
			`The desktop app is still 0.5.6 beside PrismaLens 0.5.7. To update it, quit it and run the installer again: ${rerun}`,
		);
		const current = "version=0.5.7\r\ndesktop=1\r\ndesktop_app=/h/app\r\ndesktop_version=0.5.7\r\n";
		expect(desktopAppHint(current, rerun, gone)).toBe(
			`The desktop app isn't at /h/app any more. To put it back, run the installer again: ${rerun}`,
		);
		expect(desktopAppHint(current, rerun, there)).toBe(null);
	});
});

describe("desktopRollbackNote", () => {
	const rerun = "curl -fsSL https://prismalens.io/install.sh | sh -s -- --version 0.5.6";
	it("says the app stayed at the version the rollback undid, and how to match it", () => {
		const receipt = "version=0.5.6\ndesktop=1\ndesktop_app=/h/app\ndesktop_version=0.5.7\n";
		expect(desktopRollbackNote(receipt, "0.5.6", rerun)).toBe(
			`The desktop app is still 0.5.7, and opening it would migrate the restored database again. Keep it closed and run: ${rerun}`,
		);
	});
	it("stays quiet when the app already matches, was never installed, or there is no receipt", () => {
		expect(desktopRollbackNote("version=0.5.6\ndesktop=1\ndesktop_version=0.5.6\n", "0.5.6", rerun)).toBe(null);
		expect(desktopRollbackNote("version=0.5.6\ndesktop=0\n", "0.5.6", rerun)).toBe(null);
		expect(desktopRollbackNote(null, "0.5.6", rerun)).toBe(null);
	});
});

describe("settleUpgradeTrial (#1279)", () => {
	const rerun = "curl -fsSL https://prismalens.io/install.sh | sh -s -- --version 0.5.6";
	const note = `The desktop app is still 0.5.7, and opening it would migrate the restored database again. Keep it closed and run: ${rerun}`;
	const receiptAt = (version: string) =>
		`version=${version}\nchannel=installer\ndesktop=1\ndesktop_app=${join(data, "desktop", "app")}\ndesktop_version=0.5.7\n`;
	const appFiles = [
		["prismalens", "0.5.7 app binary"],
		[".prismalens-install-id", "own-id"],
	] as const;
	let root: string;
	let ws: string;
	let data: string;
	let bin: string;

	const wrapper = (target: string) => `#!/bin/sh
exec "${target}" "$@"
`;
	const read = (...path: string[]) => readFileSync(join(...path), "utf8");
	const trialOn = (channel: string) => ({ from: "0.5.6", to: "0.5.7", channel, startedAt: "t" });

	// An installer upgrade at the start of its trial: the database snapshotted, then the app and
	// CLI replaced by 0.5.7 and the database migrated.
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "pl-settle-"));
		ws = join(root, "ws");
		data = join(root, "data");
		bin = join(root, "bin");
		mkdirSync(join(ws, "data"), { recursive: true });
		mkdirSync(join(data, "runtime", "0.5.6", "bin"), { recursive: true });
		mkdirSync(bin);
		writeFileSync(join(data, "runtime", "0.5.6", "bin", "pl"), "");
		writeFileSync(join(ws, "data", "prismalens.db"), "old-db");
		takeSnapshot(ws, trialOn("installer"));
		writeFileSync(join(ws, "data", "prismalens.db"), "new-db");
		for (const name of ["pl", "prismalens"]) {
			writeFileSync(join(bin, name), wrapper(`${data}/runtime/0.5.7/bin/${name}`));
		}
		mkdirSync(join(data, "desktop", "app"), { recursive: true });
		for (const [name, bytes] of appFiles) writeFileSync(join(data, "desktop", "app", name), bytes);
		writeFileSync(join(data, "receipt"), receiptAt("0.5.7"));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	async function settle(over: Partial<TrialDeps> = {}) {
		const log = { error: vi.fn(), warn: vi.fn() };
		const start = vi.fn(() => true);
		const ok = await settleUpgradeTrial({
			deps: {
				workspace: ws,
				trial: trialOn("installer"),
				check: async () => ({ ok: false, reason: "crashed" }),
				stop: () => true,
				start,
				// The fixture is the sh installer's, on every host.
				switchBack: () =>
					switchInstallerRuntime({ dataDir: data, binDir: bin, version: "0.5.6", platform: "linux" }),
				...over,
			},
			receiptPath: join(data, "receipt"),
			rerunCommand: rerun,
			log,
		});
		return { ok, start, errors: log.error.mock.calls, warnings: log.warn.mock.calls };
	}

	it("restores the database and CLI, and warns that the desktop app stayed newer when a trial fails after replacement", async () => {
		const run = await settle();
		expect(run.ok).toBe(false);
		expect(read(join(ws, "data"), "prismalens.db")).toBe("old-db");
		expect(read(bin, "pl")).toBe(wrapper(join(data, "runtime", "0.5.6", "bin", "pl")));
		expect(read(bin, "prismalens")).toBe(wrapper(join(data, "runtime", "0.5.6", "bin", "prismalens")));
		expect(read(data, "receipt")).toBe(receiptAt("0.5.6"));
		expect(readdirSync(join(data, "desktop", "app")).sort()).toEqual([".prismalens-install-id", "prismalens"]);
		expect(read(data, "desktop", "app", "prismalens")).toBe("0.5.7 app binary");
		expect(read(data, "desktop", "app", ".prismalens-install-id")).toBe("own-id");
		expect(run.start).toHaveBeenCalledTimes(1);
		expect(run.errors).toEqual([["0.5.7 didn't come up (crashed). The database is restored and 0.5.6 runs again."]]);
		expect(run.warnings).toEqual([[note]]);
	});

	it("names the later version that committed when that one isn't answering", async () => {
		commitUpdate(ws, "0.5.8");
		const run = await settle();
		expect(run.ok).toBe(false);
		expect(run.errors).toEqual([
			["0.5.8 is installed and your data is kept, but it isn't answering: crashed. Once that is fixed, run: pl service restart"],
		]);
		expect(run.start).not.toHaveBeenCalled();
	});

	it("doesn't claim a restore when the version it came from had already closed the trial", async () => {
		commitUpdate(ws, "0.5.6");
		writeFileSync(join(ws, "data", "prismalens.db"), "written since");
		const run = await settle();
		expect(run.ok).toBe(false);
		expect(run.errors).toEqual([["0.5.7 didn't come up (crashed). 0.5.6 runs again, on the database it was using."]]);
		expect(run.warnings).toEqual([[note]]);
		expect(readOutcome(ws)).toMatchObject({ from: "0.5.6", to: "0.5.7", result: "rolled-back", restored: false });
		expect(read(join(ws, "data"), "prismalens.db")).toBe("written since");
	});

	it("says another upgrade took over", async () => {
		writeFileSync(join(ws, "data", "prismalens.db"), "kept");
		const first = { ...trialOn("installer"), startedAt: "2026-01-01T00:00:00.000Z" };
		commitUpdate(ws, "0.5.8");
		const run = await settle({ trial: first });
		expect(run.ok).toBe(false);
		expect(run.errors).toEqual([
			["Another upgrade took over before 0.5.7 was checked, so this one changed nothing more. See: pl service status"],
		]);
		expect(run.start).not.toHaveBeenCalled();
		expect(read(join(ws, "data"), "prismalens.db")).toBe("kept");
	});

	it("still warns about the desktop app when the database is restored but the old CLI is gone", async () => {
		rmSync(join(data, "runtime", "0.5.6"), { recursive: true });
		const run = await settle();
		expect(run.ok).toBe(false);
		expect(read(join(ws, "data"), "prismalens.db")).toBe("old-db");
		expect(run.start).not.toHaveBeenCalled();
		expect(run.errors).toEqual([
			[
				"0.5.7 didn't come up. The database is restored to before the upgrade, but crashed; the installer no longer keeps 0.5.6, so the service is stopped.",
			],
		]);
		expect(run.warnings).toEqual([[note]]);
	});

	it("says nothing is restored yet and skips the downgrade note when stopping the failed trial fails", async () => {
		const run = await settle({ stop: () => false });
		expect(run.ok).toBe(false);
		expect(read(join(ws, "data"), "prismalens.db")).toBe("new-db");
		expect(read(data, "receipt")).toBe(receiptAt("0.5.7"));
		expect(run.start).not.toHaveBeenCalled();
		expect(run.errors).toEqual([
			["0.5.7 didn't come up (crashed; 0.5.7 couldn't be stopped, so nothing is restored yet and pl upgrade retries)."],
		]);
		expect(run.warnings).toEqual([]);
	});

	it("says a version that committed is kept, and how to go on, and restores nothing", async () => {
		commitUpdate(ws, "0.5.7");
		const run = await settle();
		expect(run.ok).toBe(false);
		expect(read(join(ws, "data"), "prismalens.db")).toBe("new-db");
		expect(read(data, "receipt")).toBe(receiptAt("0.5.7"));
		expect(run.start).not.toHaveBeenCalled();
		expect(run.errors).toEqual([
			["0.5.7 is installed and your data is kept, but it isn't answering: crashed. Once that is fixed, run: pl service restart"],
		]);
		expect(run.warnings).toEqual([]);
	});

	it("gives no desktop note outside the installer channel, even beside a receipt naming a newer app", async () => {
		const run = await settle({ trial: trialOn("npm"), switchBack: () => null });
		expect(run.ok).toBe(false);
		expect(run.errors).toEqual([["0.5.7 didn't come up (crashed). The database is restored and 0.5.6 runs again."]]);
		expect(run.warnings).toEqual([]);
	});

	it("returns true, keeps the migrated database and logs nothing for a healthy trial", async () => {
		const run = await settle({ check: async () => ({ ok: true }) });
		expect(run.ok).toBe(true);
		expect(read(join(ws, "data"), "prismalens.db")).toBe("new-db");
		expect(run.errors).toEqual([]);
		expect(run.warnings).toEqual([]);
	});
});
