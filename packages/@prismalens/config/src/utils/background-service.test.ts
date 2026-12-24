// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	installedService,
	loadLaunchdAgent,
	parseServiceUnit,
	serviceManagerKind,
	serviceOwnsWorkspace,
	serviceUnitPath,
} from "./background-service.js";

describe("background service paths", () => {
	it("is systemd on Linux, launchd on macOS, none on Windows", () => {
		expect(serviceManagerKind("linux")).toBe("systemd");
		expect(serviceManagerKind("darwin")).toBe("launchd");
		expect(serviceManagerKind("win32")).toBe("schtasks");
		expect(serviceManagerKind("freebsd")).toBe(null);
		expect(serviceUnitPath("freebsd", {}, "/h")).toBe(null);
	});
	it("honours XDG_CONFIG_HOME for the systemd unit", () => {
		expect(serviceUnitPath("linux", {}, "/h")).toBe("/h/.config/systemd/user/prismalens.service");
		expect(serviceUnitPath("linux", { XDG_CONFIG_HOME: "/c" }, "/h")).toBe("/c/systemd/user/prismalens.service");
		expect(serviceUnitPath("darwin", {}, "/h")).toBe("/h/Library/LaunchAgents/io.prismalens.server.plist");
	});
	it("keeps a backslash in a POSIX path", () => {
		const host = Object.getOwnPropertyDescriptor(process, "platform");
		Object.defineProperty(process, "platform", { value: "linux" });
		try {
			expect(
				serviceUnitPath("linux", { XDG_CONFIG_HOME: "/tmp/pl\\config" }, "/h"),
			).toBe("/tmp/pl\\config/systemd/user/prismalens.service");
		} finally {
			if (host) Object.defineProperty(process, "platform", host);
		}
	});
});

describe("installedService", () => {
	it("reads the workspace and port from an installed unit, and knows whose workspace it is", () => {
		const home = mkdtempSync(join(tmpdir(), "pl-svc-"));
		expect(installedService("linux", {}, home)).toBe(null);
		const dir = join(home, ".config", "systemd", "user");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "prismalens.service"),
			'[Service]\nEnvironment="PRISMALENS_HOME=/w/ws"\nEnvironment="PRISMALENS_PORT=3170"\n',
		);
		const service = installedService("linux", {}, home);
		expect(service).toMatchObject({ workspace: "/w/ws", port: 3170 });
		expect(serviceOwnsWorkspace("/w/ws/", service)).toBe(true);
		expect(serviceOwnsWorkspace("/w/other", service)).toBe(false);
		expect(serviceOwnsWorkspace("/w/ws", null)).toBe(false);
	});

	it("reads the bind host when the unit sets one", () => {
		const unit = '[Service]\nEnvironment="PRISMALENS_HOME=/w"\nEnvironment="PRISMALENS_PORT=3170"\nEnvironment="PRISMALENS_HOST=192.168.1.10"\n';
		expect(parseServiceUnit(unit, "/u")).toMatchObject({ host: "192.168.1.10" });
		const plist = "<key>PRISMALENS_HOME</key><string>/w</string><key>PRISMALENS_PORT</key><string>3170</string><key>PRISMALENS_HOST</key><string>::</string>";
		expect(parseServiceUnit(plist, "/u")).toMatchObject({ host: "::" });
		const zoned = unit.replace("192.168.1.10", "fe80::1%%en0");
		expect(parseServiceUnit(zoned, "/u")).toMatchObject({ host: "fe80::1%en0" });
		expect(parseServiceUnit(unit.replace(/.*HOST.*\n/, ""), "/u")?.host).toBeUndefined();
	});
});

describe("loadLaunchdAgent", () => {
	const print = "launchctl print gui/501/io.prismalens.server";
	const load = "launchctl bootstrap gui/501 /p.plist";
	/** launchd that keeps the old job for `closing` looks, then refuses to load `refusals` times. */
	async function loadFrom({ closing, refusals }: { closing: number; refusals: number }) {
		let clock = 0;
		const ran: string[] = [];
		const loaded = await loadLaunchdAgent(501, "/p.plist", {
			run: (argv) => {
				ran.push(argv.join(" "));
				return argv[1] === "print" ? closing-- > 0 : refusals-- <= 0;
			},
			sleep: async (ms) => {
				clock += ms;
			},
			now: () => clock,
		});
		return { loaded, ran, clock };
	}

	it("loads the agent at once when launchd holds no job of that name", async () => {
		expect(await loadFrom({ closing: 0, refusals: 0 })).toEqual({ loaded: true, ran: [print, load], clock: 0 });
	});

	it("waits until launchd has let the old job go, then loads the agent", async () => {
		const { loaded, ran } = await loadFrom({ closing: 2, refusals: 0 });
		expect({ loaded, ran }).toEqual({ loaded: true, ran: [print, print, print, load] });
	});

	it("tries again when launchd refuses to load it", async () => {
		const { loaded, ran } = await loadFrom({ closing: 0, refusals: 2 });
		expect({ loaded, ran }).toEqual({ loaded: true, ran: [print, load, load, load] });
	});

	it("gives up after 30 s", async () => {
		const { loaded, clock } = await loadFrom({ closing: 0, refusals: Infinity });
		expect({ loaded, clock }).toEqual({ loaded: false, clock: 30_000 });
	});
});
