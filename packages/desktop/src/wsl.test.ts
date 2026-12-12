// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import * as wslModule from "./wsl.js";
import {
	missingPlChoice,
	nothingRunningChoice,
	parseDefaultDistro,
	parseDistros,
	PATH_PREAMBLE,
	parseProbe,
	parseWslSettings,
	planWslLaunch,
	portTakenByWslDialog,
	wslActive,
	wslMenuItems,
	wslMissingPl,
	wslNothingRunning,
	wslPairOperator,
	wslProbe,
	wslFailureReason,
	wslShell,
	wslUnusable,
	withCheck,
} from "./wsl.js";

const LOCK = '{"pid":42,"port":6480,"host":"127.0.0.1","startedAt":"2026-10-01T00:00:00Z"}';

describe("WSL settings", () => {
	it("is off by default and for junk", () => {
		expect(parseWslSettings(null)).toEqual({ enabled: false, distro: null, unusable: {} });
		expect(parseWslSettings("{not json")).toEqual({ enabled: false, distro: null, unusable: {} });
		expect(parseWslSettings('{"enabled":"yes","distro":""}')).toEqual({
			enabled: false,
			distro: null,
			unusable: {},
		});
	});

	it("reads a stored switch and distro", () => {
		expect(parseWslSettings('{"enabled":true,"distro":"Ubuntu"}')).toEqual({
			enabled: true,
			distro: "Ubuntu",
			unusable: {},
		});
	});

	it("keeps the reasons distros failed their check, dropping junk (#908)", () => {
		expect(
			parseWslSettings('{"enabled":false,"distro":null,"unusable":{"rd":"no bash","x":7}}').unusable,
		).toEqual({ rd: "no bash" });
		expect(parseWslSettings('{"enabled":true,"unusable":"junk"}').unusable).toEqual({});
	});

	it("records a failed check and clears it once the distro passes (#908)", () => {
		const off = { enabled: false, distro: null, unusable: {} };
		const failed = withCheck(off, "rd", "no bash");
		expect(failed.unusable).toEqual({ rd: "no bash" });
		expect(withCheck(failed, "rd", null).unusable).toEqual({});
		// The default distro, when wsl.exe didn't name it, still keeps its reason.
		const unnamed = withCheck(off, null, "no bash");
		expect(wslMenuItems(unnamed, []).distros[0].label).toBe("Default distro (no bash)");
		expect(withCheck(unnamed, null, null).unusable).toEqual({});
	});

	it("only applies on Windows", () => {
		const on = { enabled: true, distro: "Ubuntu", unusable: {} };
		expect(wslActive("win32", on)).toBe(true);
		expect(wslActive("linux", on)).toBe(false);
		expect(wslActive("darwin", on)).toBe(false);
		expect(wslActive("win32", { enabled: false, distro: null, unusable: {} })).toBe(false);
	});
});

describe("parseDistros", () => {
	it("decodes wsl.exe's UTF-16LE list", () => {
		const raw = Buffer.from("﻿Ubuntu-24.04\r\nrancher-desktop\r\n\r\n", "utf16le");
		expect(parseDistros(raw)).toEqual(["Ubuntu-24.04", "rancher-desktop"]);
	});

	it("names the default distro from a `wsl.exe -l -v` listing (walk u20)", () => {
		const raw = Buffer.from(
			"﻿  NAME              STATE           VERSION\r\n* Ubuntu-24.04      Running         2\r\n  rancher-desktop   Stopped         2\r\n",
			"utf16le",
		);
		expect(parseDefaultDistro(raw)).toBe("Ubuntu-24.04");
		expect(parseDefaultDistro(Buffer.from("  NAME  STATE\r\n", "utf16le"))).toBeNull();
	});
});

describe("wslShell", () => {
	it("feeds a login bash on stdin, naming the distro when one is chosen", () => {
		expect(wslShell("Ubuntu")).toEqual({
			command: "wsl.exe",
			args: ["-d", "Ubuntu", "--", "bash", "-l", "-s"],
		});
		expect(wslShell(null).args).toEqual(["--", "bash", "-l", "-s"]);
	});
});

describe("parseProbe and planWslLaunch", () => {
	it("attaches to a live owner on localhost", () => {
		const probe = parseProbe(`pl=1\ninstance={"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6480,"createdBy":"test","createdAt":"2026-01-01T00:00:00Z"}\nlock=${LOCK}\nalive=1\n`);
		expect(probe.lock.kind).toBe("held");
		expect(planWslLaunch(probe)).toEqual({
			kind: "attach",
			pid: 42,
			target: { protocol: "http", host: "localhost", port: 6480 },
		});
	});

	it("reports nothing running for a stale or free lock, and never starts anything there (walk u20)", () => {
		const stale = parseProbe(`pl=1\nservice=1\ninstance={"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6481,"createdBy":"test","createdAt":"2026-01-01T00:00:00Z"}\nlock=${LOCK}\n`);
		expect(stale.lock.kind).toBe("stale");
		expect(planWslLaunch(stale)).toEqual({ kind: "none", reason: "nothing-running" });
		const free = parseProbe("pl=1\n");
		expect(free).toMatchObject({ hasPl: true, port: null });
		expect(planWslLaunch(free)).toEqual({ kind: "none", reason: "nothing-running" });

		// The app's whole script set: a probe and the operator pairing, nothing that starts or stops `pl`.
		expect(wslModule).not.toHaveProperty("wslUp");
		expect(wslModule).not.toHaveProperty("wslServiceStart");
		expect(wslModule).not.toHaveProperty("wslStop");
		for (const script of [wslProbe("U").script, wslPairOperator("U").script]) {
			// `kill -0` is the probe's liveness test, not a stop.
			expect(script).not.toMatch(/\bpl up\b|systemctl|\bkill (?!-0\b)/);
		}
	});

	it("asks, then retries, relaunches on the Windows copy with the switch off, or quits", () => {
		expect(wslNothingRunning("Ubuntu")).toEqual({
			message: "Nothing is running in Ubuntu",
			detail: "Run `pl up` there, or `pl service install` once. Then Retry.",
			buttons: ["Retry", "Run on Windows instead", "Quit"],
		});
		expect(wslNothingRunning(null).message).toBe("Nothing is running in the default WSL distro");
		const on = { enabled: true, distro: "Ubuntu", unusable: {} };
		expect(nothingRunningChoice(on, 0)).toEqual({ kind: "retry" });
		expect(nothingRunningChoice(on, 1)).toEqual({
			kind: "relaunch",
			settings: { enabled: false, distro: "Ubuntu", unusable: {} },
		});
		expect(nothingRunningChoice(on, 2)).toEqual({ kind: "quit" });
	});

	it("names the distro with no pl and offers Windows, Retry or Quit (#673 w49)", () => {
		expect(wslMissingPl("Ubuntu")).toEqual({
			message: "PrismaLens is not installed in the Ubuntu WSL distro",
			detail:
				"Install it there (npm install -g prismalens, or curl -fsSL https://prismalens.io/install.sh | sh) so `pl` is on the login shell's PATH, or run PrismaLens on Windows instead. The npm package downloads PrismaLens on its first run: behind a proxy set HTTPS_PROXY there, and where only a mirror is reachable set PRISMALENS_RELEASE_BASE_URL (pl --launcher-help).",
			buttons: ["Run on Windows instead", "Retry", "Quit"],
		});
		expect(wslMissingPl(null, "Debian").message).toBe(
			"PrismaLens is not installed in the default WSL distro (Debian)",
		);
		expect(wslMissingPl(null).message).toBe("PrismaLens is not installed in the default WSL distro");
		const on = { enabled: true, distro: null, unusable: {} };
		expect(missingPlChoice(on, 0)).toEqual({
			kind: "relaunch",
			settings: { enabled: false, distro: null, unusable: {} },
		});
		expect(missingPlChoice(on, 1)).toEqual({ kind: "retry" });
		expect(missingPlChoice(on, 2)).toEqual({ kind: "quit" });
	});

	it("keeps the instance id, and offers the WSL copy when it holds the port (#673 w50)", () => {
		expect(parseProbe(`pl=1\ninstance={"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6473,"createdBy":"test","createdAt":"2026-01-01T00:00:00Z"}\n`)).toMatchObject({
			instanceId: "11111111-1111-4111-8111-111111111111",
			port: 6473,
		});
		expect(parseProbe("pl=1\n").instanceId).toBeNull();
		expect(portTakenByWslDialog({ port: 6473, distro: "Ubuntu" })).toEqual({
			message: "Port 6473 is used by the PrismaLens running in WSL (Ubuntu)",
			detail: "Use it from this app, or stop it in WSL and relaunch to run a Windows copy here.",
			buttons: ["Use the PrismaLens in WSL", "Quit"],
		});
		// With a free port the app can also run its own copy (#673 w50).
		expect(portTakenByWslDialog({ port: 6473, distro: "Ubuntu", freePort: 6474 })).toMatchObject({
			buttons: ["Use the PrismaLens in WSL", "Start here on port 6474", "Quit"],
			freePort: 6474,
		});
		expect(portTakenByWslDialog({ port: 6473, distro: null }).message).toBe(
			"Port 6473 is used by the PrismaLens running in WSL (the default distro)",
		);
	});

	it("reports a missing pl and an unreadable lock", () => {
		const probe = parseProbe("lock=garbage\r\n");
		expect(probe.hasPl).toBe(false);
		expect(probe.lock.kind).toBe("unreadable");
	});
});

describe("a distro the probe can't run in (#908)", () => {
	it("names why from wsl.exe's output", () => {
		// What a container engine's distro prints for `-- bash -l -s` (no bash).
		expect(wslFailureReason("Error: Command failed: wsl.exe -d rd -- bash -l -s\n/bin/sh: bash: not found")).toBe(
			"no bash",
		);
		expect(wslFailureReason("<3>WSL (12) ERROR: CreateProcessCommon:559: execvpe(bash) failed: No such file or directory")).toBe(
			"no bash",
		);
		// wsl.exe's own messages are UTF-16; a NUL between every character.
		const utf16 = "There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND"
			.split("")
			.join("\0");
		expect(wslFailureReason(utf16)).toBe("not installed");
		expect(wslFailureReason("Error: spawn wsl.exe ENOENT")).toBe("WSL is not installed");
		expect(wslFailureReason("Error: Command failed: timed out")).toBe("WSL could not start it");
	});

	it("offers the way back to Windows at boot, and only OK from the tray", () => {
		const atBoot = wslUnusable({ distro: null, defaultName: "rd", reason: "no bash", atBoot: true });
		expect(atBoot.message).toBe("PrismaLens can't run in the default WSL distro (rd): no bash");
		expect(atBoot.buttons).toEqual(["Run on Windows instead", "Retry", "Quit"]);
		const on = { enabled: true, distro: null, unusable: { rd: "no bash" } };
		expect(missingPlChoice(on, 0)).toEqual({
			kind: "relaunch",
			settings: { enabled: false, distro: null, unusable: { rd: "no bash" } },
		});
		const fromTray = wslUnusable({ distro: "rd", defaultName: null, reason: "not installed", atBoot: false });
		expect(fromTray.message).toBe("PrismaLens can't run in the rd WSL distro: not installed");
		expect(fromTray.detail).toContain("was not saved");
		expect(fromTray.buttons).toEqual(["OK"]);
	});
});

describe("wslMenuItems", () => {
	it("shows why a distro failed its check beside its name (#908)", () => {
		const settings = { enabled: false, distro: null, unusable: { rd: "no bash" } };
		expect(wslMenuItems(settings, ["rd", "Ubuntu"], "rd").distros.map((d) => d.label)).toEqual([
			"Default distro (rd) (no bash)",
			"rd (no bash)",
			"Ubuntu",
		]);
	});

	it("keeps a saved distro that WSL no longer lists, with its reason (#908)", () => {
		const settings = { enabled: true, distro: "gone", unusable: { gone: "not installed" } };
		expect(wslMenuItems(settings, ["Ubuntu"]).distros.map((d) => [d.label, d.checked])).toEqual([
			["Default distro", false],
			["Ubuntu", false],
			["gone (not installed)", true],
		]);
		expect(wslMenuItems({ ...settings, distro: "Ubuntu" }, ["Ubuntu"]).distros).toHaveLength(2);
	});

	it("checks the stored distro and names WSL's default", () => {
		const items = wslMenuItems({ enabled: true, distro: "Debian", unusable: {} }, ["Ubuntu", "Debian"], "Ubuntu");
		expect(items.toggle).toMatchObject({ label: "Use PrismaLens in WSL", checked: true });
		expect(items.distros.map((d) => [d.label, d.checked])).toEqual([
			["Default distro (Ubuntu)", false],
			["Ubuntu", false],
			["Debian", true],
		]);
		expect(wslMenuItems({ enabled: false, distro: null, unusable: {} }, []).distros[0].label).toBe(
			"Default distro",
		);
	});
});

describe("scripts", () => {
	it("load nvm and drop Windows PATH entries before anything runs", () => {
		expect(PATH_PREAMBLE).toContain('. "$NVM_DIR/nvm.sh"');
		expect(PATH_PREAMBLE).toContain('"$NVM_DIR"/versions/node/*/bin');
		expect(PATH_PREAMBLE).toContain("grep -v '^/mnt/'");
		for (const run of [wslProbe("U"), wslPairOperator("U")]) {
			expect(run.script.startsWith(PATH_PREAMBLE)).toBe(true);
		}
	});
});

describe("parseProbe lock kind by process start (#1356)", () => {
	const lockWith = (processStart?: string): string =>
		JSON.stringify({
			pid: 42,
			port: 6480,
			host: "127.0.0.1",
			startedAt: "2026-10-01T00:00:00Z",
			...(processStart ? { processStart } : {}),
		});
	// parseProbe reports the owner's pid, port and startedAt, not the start token.
	const owner = {
		pid: 42,
		port: 6480,
		startedAt: "2026-10-01T00:00:00Z",
	};

	it("is held when the live pid's pidticks equal the recorded ticks", () => {
		expect(
			parseProbe(`lock=${lockWith("ticks:5000")}\nalive=1\npidticks=5000\n`).lock,
		).toEqual({ kind: "held", owner });
	});

	it("is stale when the live pid's pidticks differ from the recorded ticks by 1: the pid was reused", () => {
		expect(
			parseProbe(`lock=${lockWith("ticks:5000")}\nalive=1\npidticks=5001\n`).lock,
		).toEqual({ kind: "stale", owner });
	});

	it("is held when the probe printed no pidticks line", () => {
		expect(parseProbe(`lock=${lockWith("ticks:5000")}\nalive=1\n`).lock).toEqual({
			kind: "held",
			owner,
		});
	});

	it("is held when the lock records no processStart, whatever pidticks says", () => {
		expect(parseProbe(`lock=${lockWith()}\nalive=1\npidticks=5001\n`).lock).toEqual({
			kind: "held",
			owner,
		});
	});

	it("is held when the recorded start is ms-kind, which a distro never reads", () => {
		expect(
			parseProbe(`lock=${lockWith("ms:1")}\nalive=1\npidticks=5001\n`).lock,
		).toEqual({ kind: "held", owner });
	});

	it("is stale when the pid is not alive, whatever pidticks says", () => {
		expect(
			parseProbe(`lock=${lockWith("ticks:5000")}\npidticks=5000\n`).lock,
		).toEqual({ kind: "stale", owner });
	});
});


describe("WSL marker refusal", () => {
	const home = "/home/u/.prismalens";
	const input = (marker: string) => `pl=1\nhome=${home}\ninstance=${marker}\nlock=${LOCK}\nalive=1\n`;

	it("refuses a newer marker despite a live lock", () => {
		const probe = parseProbe(input('{"format":2}'));
		const message = "This PrismaLens home at /home/u/.prismalens was made by a newer version (format 2); open it with that version or set PRISMALENS_HOME to another folder. Nothing was changed.";
		expect(probe.refused).toBe(message);
		expect(probe.lock.kind).toBe("held");
		expect(planWslLaunch(probe)).toEqual({ kind: "none", reason: "refused", message });
	});

	it("refuses a damaged marker despite a live lock", () => {
		const probe = parseProbe(input("{}"));
		const message = '/home/u/.prismalens/home.json must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}; set PRISMALENS_HOME to another folder, or restore the file. Nothing was changed.';
		expect(probe.refused).toBe(message);
		expect(probe.lock.kind).toBe("held");
		expect(planWslLaunch(probe)).toEqual({ kind: "none", reason: "refused", message });
	});

	it("attaches to the same live lock with a valid marker", () => {
		const probe = parseProbe(input('{"format":1,"instanceId":"11111111-1111-4111-8111-111111111111","port":6480,"createdBy":"test","createdAt":"2026-01-01T00:00:00Z"}'));
		expect(probe.refused).toBeNull();
		expect(probe.lock.kind).toBe("held");
		expect(planWslLaunch(probe)).toEqual({ kind: "attach", pid: 42, target: { protocol: "http", host: "localhost", port: 6480 } });
	});
});
