// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { describe, expect, it } from "vitest";
import {
	runningLine,
	serviceFailed,
	unitInTransition,
	upgradeLine,
	userManagerMissing,
	windowsStatus,
} from "./service.js";

const reply = (out: string, ok = true) => () => ({ ok, out });

describe("serviceFailed (#776 review)", () => {
	it.each([
		["ActiveState=active\nSubState=running", false],
		["ActiveState=activating\nSubState=start", false],
		["ActiveState=activating\nSubState=auto-restart", true],
		["ActiveState=failed\nSubState=failed", true],
		["ActiveState=inactive\nSubState=dead", true],
	])("systemd %j is down: %s", async (out, down) => {
		expect(await serviceFailed("systemd", 1000, reply(out))).toBe(down);
	});

	it.each([
		["state = running\n\tlast exit code = (never exited)", false],
		["state = running\n\tlast exit code = 0", false],
		["state = not running\n\tlast exit code = 0", true],
		["state = spawn scheduled\n\tlast exit code = 1", true],
	])("launchd %j is down: %s", async (out, down) => {
		expect(await serviceFailed("launchd", 501, reply(out))).toBe(down);
	});

	it("reads a job the manager no longer knows as down", async () => {
		expect(await serviceFailed("launchd", 501, reply("", false))).toBe(true);
		expect(await serviceFailed("systemd", 1000, reply("", false))).toBe(true);
	});
});

describe("upgradeLine", () => {
	const update = { from: "0.6.0", to: "0.6.1", at: "2026-12-28T10:20:30.000Z" };
	const kept = { ...update, result: "committed" as const, reason: "Port 6473 is in use" };

	it("says a kept version that isn't running is installed, why it stopped and what to do", () => {
		expect(upgradeLine(kept, false)).toBe(
			"0.6.0 → 0.6.1 on 2026-12-28 10:20. 0.6.1 is installed and your data is kept, but it isn't answering: Port 6473 is in use. Once that is fixed, run: pl service restart",
		);
	});

	it("is only the versions and the time once it runs, or when nothing went wrong", () => {
		expect(upgradeLine(kept, true)).toBe("0.6.0 → 0.6.1 on 2026-12-28 10:20");
		expect(upgradeLine({ ...update, result: "committed" }, false)).toBe("0.6.0 → 0.6.1 on 2026-12-28 10:20");
	});

	it("says how to go back while the version that couldn't start is still installed and down", () => {
		const undone = {
			...update,
			result: "restored-only" as const,
			restored: true,
			reason: "Startup failed: no such table",
			goBack: "To go back to 0.6.0, run: pl upgrade",
		};
		const what = "0.6.0 → 0.6.1 database restored on 2026-12-28 10:20: Startup failed: no such table";
		expect(upgradeLine(undone, false)).toBe(`${what}\n           To go back to 0.6.0, run: pl upgrade`);
		expect(upgradeLine(undone, true)).toBe(what);
	});

	it("still names a rollback and its reason", () => {
		expect(upgradeLine({ ...update, result: "rolled-back", reason: "crashed" }, true)).toBe(
			"0.6.0 → 0.6.1 rolled back to 0.6.0 on 2026-12-28 10:20: crashed",
		);
	});
});

describe("userManagerMissing (#673)", () => {
	it("WSL without systemd as PID 1 → turn systemd on in wsl.conf", () => {
		expect(
			userManagerMissing({ wsl: true, pid1: "init", userBus: false }),
		).toMatch(/WSL isn't running systemd/);
	});
	it("systemd running but no user bus → enable linger, new shell", () => {
		const msg = userManagerMissing({
			wsl: true,
			pid1: "systemd",
			userBus: false,
		});
		expect(msg).toContain('sudo loginctl enable-linger "$(id -un)"');
		expect(msg).toMatch(/open a new shell/);
		expect(msg).not.toMatch(/wsl\.conf/);
	});
	it("a user bus that still fails → run as yourself, not sudo", () => {
		expect(
			userManagerMissing({ wsl: false, pid1: "systemd", userBus: true }),
		).toMatch(/not with sudo/);
	});
});

describe("unitInTransition (#673)", () => {
	it.each([
		["ActiveState=activating\nSubState=start", true],
		["ActiveState=deactivating\nSubState=stop-sigterm", true],
		["ActiveState=reloading\nSubState=reload", true],
		["ActiveState=activating\nSubState=auto-restart", false],
		["ActiveState=inactive\nSubState=dead", false],
		["ActiveState=active\nSubState=running", false],
	])("systemd %j in transition: %s", (out, moving) => {
		expect(unitInTransition("systemd", reply(out))).toBe(moving);
	});
	it("never for launchd or an unknown unit", () => {
		expect(unitInTransition("launchd", reply("ActiveState=activating"))).toBe(
			false,
		);
		expect(unitInTransition("systemd", reply("", false))).toBe(false);
	});
	it("status says restarting rather than no", () => {
		expect(runningLine({ kind: "not-running" }, "x", null, true)).toBe(
			"restarting",
		);
		expect(runningLine({ kind: "not-running" }, "x", null)).toBe("no");
	});
});

describe("the Windows service (schtasks)", () => {
	const status = { pid: 1, child: 2, starts: 1, lastExit: 1 };
	it.each([
		["running", false],
		["waiting", true],
		["stopping", true],
	] as const)("a %s supervisor is down: %s", async (state, down) => {
		expect(await serviceFailed("schtasks", 0, reply(""), async () => ({ ...status, state }))).toBe(down);
	});

	it("no supervisor is down", async () => {
		expect(await serviceFailed("schtasks", 0, reply(""), async () => null)).toBe(true);
	});

	const unit = {
		manager: "schtasks" as const,
		task: "PrismaLens-PC-me",
		token: "t",
		workspace: "C:\\ws",
		port: 6473,
		program: ["C:\\n\\node.exe", "C:\\p\\pl.js"],
		args: ["up", "--no-open"],
		env: {},
		logPath: "C:\\ws\\logs\\service.log",
	};

	it("status names the task and stored paths, and says how to stop it", () => {
		expect(
			windowsStatus(unit, "ready", [], { ...status, state: "running" }),
		).toEqual({
			lines: [
				"Task:      PrismaLens-PC-me (starts when you sign in)",
				"Starts:    C:\\n\\node.exe C:\\p\\pl.js",
			],
			warnings: [
				"To stop it, use pl service stop. If you end its process by hand, Windows starts it again within 5 minutes.",
			],
		});
	});

	it("status says a stopped service won't start at sign-in, and how to start it", () => {
		const s = windowsStatus(unit, "disabled", [], null);
		expect(s.lines[0]).toBe(
			"Task:      PrismaLens-PC-me (stopped, and won't start when you sign in)",
		);
		expect(s.warnings).toEqual(["Start it with: pl service start"]);
	});

	it("status gives the repair for a stored path that is gone", () => {
		expect(
			windowsStatus(unit, "ready", ["C:\\n\\node.exe"], null).warnings,
		).toEqual([
			'C:\\n\\node.exe is gone, so the service can\'t start. Repair it with: pl service install --port 6473 --home "C:\\ws"',
		]);
	});
});
