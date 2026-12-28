// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	goBackAction,
	installChannel,
	installerDataDir,
	managerSwitchCommand,
	uninstallCommand,
	updateActionFor,
	upgradeCommand,
} from "./install-channel.js";
import { resolveWindowsPowerShell } from "./windows-powershell.js";

describe("installChannel", () => {
	it("tells the channels apart by launcher and by where node lives", () => {
		expect(installChannel({}, "/usr/local/bin/node")).toBe("npm");
		expect(installChannel({ PRISMALENS_RUN_MODE: "electron" }, "/x")).toBe("electron");
		expect(installChannel({ PRISMALENS_INSTALL: "standalone" }, "/x/node")).toBe("installer");
		expect(
			installChannel(
				{ PRISMALENS_INSTALL: "standalone" },
				"/opt/homebrew/Cellar/prismalens/0.5.1/libexec/node/bin/node",
			),
		).toBe("homebrew");
		expect(
			installChannel(
				{ PRISMALENS_INSTALL: "standalone" },
				"D:\\Tools\\Packages\\apps\\PrismaLens-Nightly\\current\\node\\node.exe",
			),
		).toBe("scoop");
		expect(installChannel({}, "/opt/homebrew/Cellar/node/24.1.0/bin/node")).toBe("npm");
	});
});

describe("upgradeCommand", () => {
	it("names each channel's own command, pinned when asked", () => {
		expect(upgradeCommand("npm")).toBe("npm install -g prismalens@latest");
		expect(upgradeCommand("npm", "linux", "0.5.1")).toBe("npm install -g prismalens@0.5.1");
		expect(upgradeCommand("installer", "darwin", "0.5.1")).toBe(
			"curl -fsSL https://prismalens.io/install.sh | sh -s -- --version 0.5.1",
		);
		expect(upgradeCommand("installer", "win32")).toContain("install.ps1");
		expect(upgradeCommand("homebrew")).toBe("brew upgrade prismalens");
		expect(upgradeCommand("scoop")).toBe("scoop update prismalens");
		expect(upgradeCommand("electron", "darwin", "0.5.1")).toContain("releases/tag/v0.5.1");
		expect(upgradeCommand("npm", "linux", undefined, "nightly")).toBe(
			"pl upgrade --channel nightly",
		);
		expect(upgradeCommand("npm", "linux")).toBe("npm install -g prismalens@latest");
		expect(
			upgradeCommand("npm", "linux", "0.5.4-nightly.20261111.7", "nightly"),
		).toBe("pl upgrade --channel nightly --version 0.5.4-nightly.20261111.7");
	});
});

describe("goBackAction", () => {
	const old = "0.6.0";
	it.each([
		["npm", "cli", "linux", "PRISMALENS_ALLOW_DOWNGRADE=1 pl upgrade --version 0.6.0"],
		["npm", "cli", "win32", "$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; pl upgrade --version 0.6.0"],
		["installer", "desktop", "darwin", "curl -fsSL https://prismalens.io/install.sh | PRISMALENS_ALLOW_DOWNGRADE=1 sh -s -- --version 0.6.0"],
		["installer", "cli", "win32", "$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; & ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Version 0.6.0"],
		["homebrew", "cli", "darwin", "brew uninstall prismalens && curl -fsSL https://prismalens.io/install.sh | PRISMALENS_ALLOW_DOWNGRADE=1 sh -s -- --version 0.6.0"],
		["homebrew", "desktop", "darwin", "brew uninstall --cask prismalens-app && curl -fsSL https://prismalens.io/install.sh | PRISMALENS_ALLOW_DOWNGRADE=1 sh -s -- --version 0.6.0"],
		["scoop", "cli", "win32", "scoop install prismalens@0.6.0; scoop reset prismalens@0.6.0"],
	] as const)("puts an older version back through %s (%s, %s)", (owner, surface, platform, command) => {
		expect(goBackAction(owner, surface, old, "0.6.1", platform)).toEqual({ kind: "command", command });
	});

	it("names the nightly package that is installed", () => {
		expect(goBackAction("scoop", "desktop", "0.6.1-nightly.20261201.1", "0.6.1-nightly.20261202.1", "win32")).toEqual({
			kind: "command",
			command: "scoop install prismalens-app-nightly@0.6.1-nightly.20261201.1; scoop reset prismalens-app-nightly@0.6.1-nightly.20261201.1",
		});
	});

	it("is the old release's page for an app a person installed by hand, and nothing in a source checkout", () => {
		expect(goBackAction("native-nsis", "desktop", old, "0.6.1", "win32")).toEqual({
			kind: "download",
			label: "Download the desktop installer",
			url: "https://github.com/prismalens/prismalens/releases/tag/v0.6.0",
		});
		expect(goBackAction("dev", "cli", old, "0.6.1", "linux")).toBeNull();
	});
});

describe("installerDataDir", () => {
	it("is PRISMALENS_INSTALL_DIR when set, on every platform", () => {
		expect(
			installerDataDir(
				{ PRISMALENS_INSTALL_DIR: "D:\\pl\\install", LOCALAPPDATA: "C:\\local" },
				"win32",
			),
		).toBe("D:\\pl\\install");
		expect(
			installerDataDir({ PRISMALENS_INSTALL_DIR: "/tmp/pl-home" }, "linux"),
		).toBe("/tmp/pl-home");
	});

	it("is the platform's data folder otherwise", () => {
		expect(installerDataDir({ LOCALAPPDATA: "C:\\local" }, "win32")).toBe(
			"C:\\local\\prismalens",
		);
		expect(installerDataDir({ XDG_DATA_HOME: "/x" }, "linux")).toBe(
			"/x/prismalens",
		);
	});
});

it("uninstalls the installed nightly package even when an update channel was switched", () => {
	expect(uninstallCommand("homebrew", "darwin", "/opt/homebrew/Cellar/prismalens-nightly/0.6.0/libexec/node/bin/node")).toBe(
		"brew uninstall prismalens-nightly",
	);
	expect(uninstallCommand("scoop", "win32", String.raw`D:\Scoop\apps\PrismaLens-Nightly\current\node.exe`)).toBe(
		"scoop uninstall prismalens-nightly",
	);
});

// Each Windows PowerShell 5.1 start can take seconds on a cold hosted runner, so each run gets
// its own 20s kill deadline and the test covers both runs; a hung shell still fails with ETIMEDOUT.
const POWERSHELL_TIMEOUT_MS = 20_000;
it.skipIf(process.platform !== "win32")("updates a retained Scoop target before reset, and never resets after a failed update", () => {
	const command = managerSwitchCommand("scoop", "nightly", "stable");
	const run = (exitCode: number) => execFileSync(resolveWindowsPowerShell(), [
		"-NoProfile", "-NonInteractive", "-Command",
		`function scoop {
			if ($args[0] -eq 'list') { [pscustomobject]@{ Name = 'prismalens'; Version = '0.6.0' }; return }
			$args -join ' '
			$global:LASTEXITCODE = ${exitCode}
		}
		${command}`,
	], { encoding: "utf8", windowsHide: true, timeout: POWERSHELL_TIMEOUT_MS }).trim().split(/\r?\n/);
	expect(run(0)).toEqual(["update prismalens", "reset prismalens"]);
	expect(run(1)).toEqual(["update prismalens"]);
}, 2 * POWERSHELL_TIMEOUT_MS + 5_000);
it.each([
	["homebrew", "darwin", "brew install --cask prismalens/tap/prismalens-app"],
	["scoop", "win32", "if ((scoop list '^prismalens-app$').Name -contains 'prismalens-app') { scoop update prismalens-app } else { scoop install prismalens/prismalens-app }"],
] as const)("switches %s to the offered stable desktop package from a nightly", (owner, platform, command) => {
	expect(updateActionFor("electron", owner, platform, "0.6.0", "nightly", "0.6.0-nightly.20261207.1"))
		.toEqual({ kind: "command", command });
});
