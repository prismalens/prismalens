// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { openHome } from "@prismalens/config";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type HandoffConfig,
	type HandoffDeps,
	readHandoffResult,
	restoreBackup,
	runHandoff,
	spawnLauncher,
	switchWrappers,
} from "./update-handoff.js";

vi.setConfig({ testTimeout: 6_000 }); // slowest test 1698 ms; 3x, rounded up to the second, at least 5 s (#1154)

let root: string;
let cfg: HandoffConfig;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "pl-handoff-"));
	const runtimeRoot = join(root, "data", "runtime");
	for (const v of ["0.5.1", "0.6.0", "0.5.10"]) mkdirSync(join(runtimeRoot, v, "bin"), { recursive: true });
	mkdirSync(join(root, "bin"));
	openHome(join(root, "ws"));
	mkdirSync(join(root, "ws", "state", "update"), { recursive: true });
	mkdirSync(join(root, "ws", "data", "backups"), { recursive: true });
	writeFileSync(join(root, "bin", "pl"), `#!/bin/sh\nexec "${join(runtimeRoot, "0.6.0", "bin", "pl")}" "$@"\n`);
	writeFileSync(join(root, "data", "receipt"), "version=0.6.0\nchannel=installer\n");
	writeFileSync(join(root, "ws", "data", "prismalens.db"), "migrated by 0.6.0");
	cfg = {
		pid: 42,
		mode: "terminal",
		from: "0.5.1",
		to: "0.6.0",
		healthUrl: "http://127.0.0.1:3999/health",
		workspaceDir: join(root, "ws"),
		startedAt: 1_000,
		deadlineMs: 5_000,
		logPath: join(root, "ws", "update-restart.log"),
		binDir: join(root, "bin"),
		runtimeRoot,
		upArgs: ["up", "--no-open"],
		platform: "linux",
		uid: 501,
	};
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function deps(health: (n: number) => string | null, exits = false) {
	let clock = 0;
	let calls = 0;
	const launched: string[] = [];
	const ran: string[][] = [];
	const d: HandoffDeps = {
		alive: () => clock < 500,
		health: async () => health(calls++),
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
		launch: (dir) => {
			launched.push(dir);
			return { exited: () => exits, kill: vi.fn() };
		},
		run: (argv) => {
			ran.push(argv);
			return true;
		},
		task: async (action) => {
			ran.push([action]);
			return null;
		},
	};
	return { d, launched, ran };
}

describe("runHandoff", () => {
	it("waits for the old pid, launches the new version and records done", async () => {
		const { d, launched } = deps((n) => (n < 2 ? null : "0.6.0"));
		const result = await runHandoff(cfg, d);
		expect(result.result).toBe("done");
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0")]);
		expect(readHandoffResult(cfg.workspaceDir)?.result).toBe("done");
	});

	it("rolls back wrappers and the database and starts the previous version when the new one never answers", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.500.db"), "too old");
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		const { d, launched } = deps(() => null);
		const result = await runHandoff(cfg, d);
		expect(result.result).toBe("failed");
		expect(result.reason).toContain("prismalens.a-b.2000.db");
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("before 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.5.1", "bin"));
		expect(readFileSync(join(root, "data", "receipt"), "utf8")).toContain("version=0.5.1");
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0"), join(cfg.runtimeRoot, "0.5.1")]);
	});

	it("a throwing launch of the new version fails the handoff without polling health, then restarts the previous version", async () => {
		const { d, launched } = deps(() => "0.6.0");
		const health = vi.fn(d.health);
		const launch = vi.fn((dir: string) => {
			launched.push(dir);
			if (dir.endsWith("0.6.0")) throw new Error("spawn EACCES");
			return { exited: () => false, kill: vi.fn() };
		});
		const result = await runHandoff(cfg, { ...d, health, launch });
		expect(result.result).toBe("failed");
		expect(result.reason?.startsWith("could not start 0.6.0: spawn EACCES")).toBe(true);
		expect(health).not.toHaveBeenCalled();
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0"), join(cfg.runtimeRoot, "0.5.1")]);
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
	});

	it("a throwing relaunch of the previous version still resolves failed and records the restart error", async () => {
		const { d } = deps(() => null);
		const launch = vi.fn((dir: string) => {
			if (dir.endsWith("0.5.1")) throw new Error("spawn EPERM");
			return { exited: () => false, kill: vi.fn() };
		});
		const result = await runHandoff(cfg, { ...d, launch });
		expect(result.result).toBe("failed");
		expect(result.reason?.endsWith("; could not restart 0.5.1: spawn EPERM")).toBe(true);
		const onDisk = JSON.parse(readFileSync(join(cfg.workspaceDir, "state/update/result.json"), "utf8"));
		expect(onDisk.result).toBe("failed");
		expect(onDisk.reason).toBe(result.reason);
	});

	it("gives up early when the new process exits", async () => {
		const { d } = deps(() => null, true);
		const result = await runHandoff(cfg, d);
		expect(result.reason).toContain("exited before it was ready");
	});

	it("under systemd it launches nothing and restarts the unit after a rollback", async () => {
		const { d, launched, ran } = deps(() => null);
		await runHandoff({ ...cfg, mode: "systemd" }, d);
		expect(launched).toEqual([]);
		expect(ran.map((a) => a.join(" "))).toEqual([
			"systemctl --user stop prismalens.service",
			"systemctl --user reset-failed prismalens.service",
			"systemctl --user start prismalens.service",
		]);
	});

	it("under launchd it kicks the agent", async () => {
		const { d, ran } = deps(() => null);
		await runHandoff({ ...cfg, mode: "launchd" }, d);
		expect(ran).toEqual([["launchctl", "kickstart", "-k", "gui/501/io.prismalens.server"]]);
	});

	it("under the Windows task it stops, then starts it after a rollback, and records a failed start", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		const { d, launched, ran } = deps(() => null);
		const task = d.task;
		const result = await runHandoff(
			{ ...cfg, mode: "schtasks" },
			{ ...d, task: async (action, c) => (await task(action, c)) ?? (action === "start" ? "schtasks /Run failed: denied" : null) },
		);
		expect(launched).toEqual([]);
		expect(ran).toEqual([["stop"], ["start"]]);
		expect(result.result).toBe("failed");
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("before 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toBe(
			`#!/bin/sh\nexec "${join(cfg.runtimeRoot, "0.5.1", "bin", "pl")}" "$@"\n`,
		);
		expect(result.reason).toMatch(/; schtasks \/Run failed: denied$/);
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
	});

	it("under the Windows task a failed stop leaves the database and the new version in place, and starts nothing", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		const { d, launched, ran } = deps(() => null);
		const task = d.task;
		const result = await runHandoff(
			{ ...cfg, mode: "schtasks" },
			{ ...d, task: async (action, c) => (await task(action, c)) ?? "the supervisor (pid 7) didn't stop" },
		);
		expect(ran).toEqual([["stop"]]);
		expect(launched).toEqual([]);
		expect(result.result).toBe("failed");
		expect(result.reason).toBe(
			"0.6.0 didn't answer on http://127.0.0.1:3999/health within 5s; the supervisor (pid 7) didn't stop; the database and 0.6.0 were left in place",
		);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toBe(
			`#!/bin/sh\nexec "${join(cfg.runtimeRoot, "0.6.0", "bin", "pl")}" "$@"\n`,
		);
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
	});
});

describe("runHandoff log rotation (#1487)", () => {
	const CAP = 8 * 1024 * 1024;

	it("moves a log over 8 MiB, whole, over .1 before it launches the new version", async () => {
		const old = Buffer.alloc(CAP + 1, "a");
		old.write("head");
		old.write("tail", CAP - 3);
		writeFileSync(cfg.logPath, old);
		writeFileSync(`${cfg.logPath}.1`, "stale");
		const { d } = deps(() => "0.6.0");
		const atLaunch: { logExists: boolean; rotated: number }[] = [];
		const size = (p: string) => (existsSync(p) ? statSync(p).size : 0);
		await runHandoff(cfg, {
			...d,
			launch: () => {
				atLaunch.push({ logExists: existsSync(cfg.logPath), rotated: size(`${cfg.logPath}.1`) });
				return { exited: () => false, kill: vi.fn() };
			},
		});
		expect(atLaunch).toEqual([{ logExists: false, rotated: CAP + 1 }]);
		expect(readFileSync(`${cfg.logPath}.1`).equals(old)).toBe(true);
	});

	it("keeps a log of exactly 8 MiB in place", async () => {
		writeFileSync(cfg.logPath, Buffer.alloc(CAP, "a"));
		const { d } = deps(() => "0.6.0");
		await runHandoff(cfg, d);
		expect(statSync(cfg.logPath).size).toBe(CAP);
		expect(existsSync(`${cfg.logPath}.1`)).toBe(false);
	});
});

describe("switchWrappers", () => {
	it("never matches a version inside a longer one", () => {
		writeFileSync(join(cfg.binDir, "pl"), `exec "${join(cfg.runtimeRoot, "0.5.10", "bin", "pl")}"\n`);
		switchWrappers(cfg.binDir, cfg.runtimeRoot, "0.5.1", "0.6.0", join(root, "data"));
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain("0.5.10");
	});

	it("refuses a runtime that is gone", () => {
		expect(switchWrappers(cfg.binDir, cfg.runtimeRoot, "0.6.0", "0.4.0", root)).toContain("gone");
	});
});

describe("restoreBackup", () => {
	it("restores the newest eligible backup and removes SQLite sidecars", () => {
		const data = join(cfg.workspaceDir, "data");
		writeFileSync(join(data, "backups", "prismalens.20260301_z-20260401_y.1000.db"), "older");
		writeFileSync(join(data, "backups", "prismalens.20260101_a-20260201_b.2000.db"), "newer");
		writeFileSync(join(data, "prismalens.db-wal"), "wal");
		writeFileSync(join(data, "prismalens.db-shm"), "shm");
		expect(restoreBackup(cfg.workspaceDir, 1000)).toBe("prismalens.20260101_a-20260201_b.2000.db");
		expect(readFileSync(join(data, "prismalens.db"), "utf8")).toBe("newer");
		expect(existsSync(join(data, "prismalens.db-wal"))).toBe(false);
		expect(existsSync(join(data, "prismalens.db-shm"))).toBe(false);
	});
	it("restores nothing when no backup is newer than the install", () => {
		expect(restoreBackup(cfg.workspaceDir, 1_000)).toBeNull();
	});
});

describe("spawnLauncher", () => {
	it("passes complex arguments with spaces, & and % intact to the launcher", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pl-spawn-"));
		try {
			const outFile = join(dir, "args.json");
			writeFileSync(
				join(dir, "echo.js"),
				`const fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify(process.argv.slice(2)));\n`,
			);
			const isWin = process.platform === "win32";
			const launcherFile = join(dir, isWin ? "pl.cmd" : "pl");
			if (isWin) {
				writeFileSync(launcherFile, '@node "%~dp0echo.js" %*\n');
			} else {
				writeFileSync(
					launcherFile,
					'#!/bin/sh\nexec node "$(dirname "$0")/echo.js" "$@"\n',
					{ mode: 0o755 },
				);
			}

			const args = ["up", "--home", "C:\\a b&c%PATH%d"];
			const child = spawnLauncher(launcherFile, args, "ignore");
			await new Promise<void>((resolve, reject) => {
				child.on("exit", (code) => {
					if (code === 0) resolve();
					else reject(new Error(`launcher exited with code ${code}`));
				});
				child.on("error", reject);
			});

			const recorded = JSON.parse(readFileSync(outFile, "utf8"));
			expect(recorded).toEqual(args);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
