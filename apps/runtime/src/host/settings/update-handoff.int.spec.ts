// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { commitUpdate, pendingUpdate, readOutcome, readTrial, takeSnapshot } from "../../cli/upgrade-trial.js";
import { openHome, readHomeMarker, serviceUnitPath, WORKSPACE_LOCK_FILE } from "../config/index.js";
import { completePendingRestore } from "../../store/migrator/index.js";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type HandoffConfig,
	type HandoffDeps,
	readHandoffResult,
	runHandoff,
	spawnLauncher,
	stageBackup,
	switchWrappers,
} from "./update-handoff.js";

vi.setConfig({ testTimeout: 6_000 }); // slowest test 1698 ms; 3x, rounded up to the second, at least 5 s (#1154)

/** A file whose folder this process may not look into. */
const unreadable = vi.hoisted(() => ({ path: "" }));
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	const statSync = ((path: string, options?: object) => {
		if (path === unreadable.path) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
		return fs.statSync(path, options);
	}) as typeof fs.statSync;
	return { ...fs, statSync, default: { ...fs, statSync } };
});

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
		healthUrl: "http://127.0.0.1:3999/api/instance",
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

/** A launched version that exits when it is told to. */
function stoppable(exited = false) {
	return {
		exited: () => exited,
		kill: () => {
			exited = true;
		},
	};
}

function deps(health: (n: number) => string | null, exits = false) {
	let clock = 0;
	let calls = 0;
	const launched: string[] = [];
	const ran: string[][] = [];
	const d: HandoffDeps = {
		alive: () => clock < 500,
		health: async () => {
			const version = health(calls++);
			return version === null ? null : { version, instanceId: readHomeMarker(cfg.workspaceDir)?.instanceId };
		},
		sleep: async (ms) => {
			clock += ms;
		},
		now: () => clock,
		launch: (dir) => {
			launched.push(dir);
			return stoppable(exits);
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

	it.each(["terminal", "systemd"] as const)("in %s mode, stops and starts nothing when the old version is still running after a minute", async (mode) => {
		const { d, launched, ran } = deps(() => null);
		const wrapper = readFileSync(join(cfg.binDir, "pl"), "utf8");
		const result = await runHandoff({ ...cfg, mode }, { ...d, alive: () => true });
		expect(result).toMatchObject({ result: "failed", reason: "0.5.1 kept running, so 0.6.0 wasn't started" });
		expect(d.now()).toBe(60_000);
		expect(launched).toEqual([]);
		expect(ran).toEqual([]);
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toBe(wrapper);
		expect(readHandoffResult(cfg.workspaceDir)).toEqual({ ...result, startedAt: cfg.startedAt });
	});

	it("a machine that sleeps while the old version stops doesn't use up its minute", async () => {
		const { d, launched } = deps(() => "0.6.0");
		let slept = 0;
		let checks = 0;
		const result = await runHandoff(cfg, {
			...d,
			alive: () => checks++ < 4,
			now: () => d.now() + slept,
			sleep: async (ms) => {
				await d.sleep(ms);
				slept = 8 * 60 * 60_000;
			},
		});
		expect(result.result).toBe("done");
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0")]);
		expect(result.at).toBe(new Date(d.now() + slept).toISOString());
	});

	it("a machine that sleeps while the new version starts doesn't roll it back", async () => {
		let slept = 0;
		const { d, launched } = deps((n) => {
			slept = 8 * 60 * 60_000;
			return n < 2 ? null : "0.6.0";
		});
		const result = await runHandoff({ ...cfg, deadlineMs: 120_000 }, { ...d, now: () => d.now() + slept });
		expect(result.result).toBe("done");
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0")]);
	});

	it("a new version that becomes ready during the last wait is done", async () => {
		// Asked once a second for 5 s, then once more.
		const { d } = deps((n) => (n < 5 ? null : "0.6.0"));
		expect((await runHandoff(cfg, d)).result).toBe("done");
		expect(readHandoffResult(cfg.workspaceDir)?.result).toBe("done");
	});

	it("a log it may not read costs the reason its last line, not the handoff", async () => {
		unreadable.path = cfg.logPath;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const { d, launched } = deps(() => null, true);
			const result = await runHandoff(cfg, d);
			expect(result.reason).toBe(`0.6.0 exited before it was ready (full log: ${cfg.logPath})`);
			expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0"), join(cfg.runtimeRoot, "0.5.1")]);
			expect(warn.mock.calls).toEqual([[`Could not read ${cfg.logPath}: EACCES: permission denied`]]);
		} finally {
			warn.mockRestore();
			unreadable.path = "";
		}
	});

	it("another home's server on the port, on the new version, doesn't count as the new version", async () => {
		const { d } = deps(() => null);
		const result = await runHandoff(cfg, { ...d, health: async () => ({ version: "0.6.0", instanceId: "another home" }) });
		expect(result.result).toBe("failed");
		expect(result.reason).toMatch(/^0\.6\.0 didn't answer on http:\/\/127\.0\.0\.1:3999\/api\/instance within 5s/);
	});

	it("restores the database, starts the previous version and frees the workspace when a wrapper can't be switched", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		rmSync(join(cfg.binDir, "pl"));
		mkdirSync(join(cfg.binDir, "pl"));
		const { d, launched } = deps(() => null);
		const result = await runHandoff(cfg, d);
		expect(result.reason).toMatch(/; database restored from prismalens\.a-b\.2000\.db; pl still starts 0\.6\.0: EISDIR/);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("before 0.6.0");
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0"), join(cfg.runtimeRoot, "0.5.1")]);
		expect(existsSync(join(cfg.workspaceDir, WORKSPACE_LOCK_FILE))).toBe(false);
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

	const PORT_TAKEN = "Port 3999 on 127.0.0.1 is already in use.";
	it.each([
		["runs but doesn't answer", "terminal", false, ["0.6.0"], "0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s", "pl up"],
		["found its port taken", "terminal", true, ["0.6.0", "0.6.0"], "0.6.0 exited before it was ready", "pl up"],
		["found its port taken as a service", "systemd", false, [], "0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s", "pl service restart"],
	] as const)("keeps a new version that committed and then %s, and says so with the reason", async (_how, mode, exits, versions, what, next) => {
		const log = mode === "terminal" ? cfg.logPath : join(cfg.workspaceDir, "logs", "service.log");
		mkdirSync(dirname(log), { recursive: true });
		writeFileSync(log, "ERROR: an earlier version's trouble\n");
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		writeFileSync(join(cfg.workspaceDir, "state", "update", "handoff.json"), JSON.stringify(cfg));
		writeFileSync(join(cfg.workspaceDir, "state", "update", "result.json"), "{}\n");
		const { d, launched, ran } = deps(() => null, exits);
		let started = false;
		const result = await runHandoff(
			{ ...cfg, mode },
			{
				...d,
				health: async () => {
					if (!started) {
						started = true;
						commitUpdate(cfg.workspaceDir, "0.6.0");
						writeFileSync(log, `ERROR: ${PORT_TAKEN} {"context":"Bootstrap"}\n`, { flag: "a" });
					}
					return null;
				},
			},
		);
		const why = `${what}: ${PORT_TAKEN} (full log: ${log})`;
		expect(result).toMatchObject({
			result: "failed",
			reason: `0.6.0 is installed and your data is kept, but it isn't answering: ${why}. Once that is fixed, run: ${next}`,
		});
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
		// What `pl service status` reads.
		expect(readOutcome(cfg.workspaceDir)).toMatchObject({ from: "0.5.1", to: "0.6.0", result: "committed", startedAt: "1000", reason: why });
		expect(ran).toEqual([]);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.6.0", "bin"));
		expect(launched).toEqual(versions.map((v) => join(cfg.runtimeRoot, v)));
	});

	it("quotes an error the new service wrote before the old version was seen to be gone", async () => {
		const log = join(cfg.workspaceDir, "logs", "service.log");
		mkdirSync(dirname(log), { recursive: true });
		writeFileSync(log, "ERROR: an earlier version's trouble\n");
		const { d } = deps(() => null);
		let wrote = false;
		const result = await runHandoff(
			{ ...cfg, mode: "systemd" },
			{
				...d,
				sleep: async (ms) => {
					await d.sleep(ms);
					if (wrote || d.alive(cfg.pid)) return;
					wrote = true;
					writeFileSync(log, `ERROR: ${PORT_TAKEN}\n`, { flag: "a" });
				},
			},
		);
		expect(result.reason).toContain(`within 5s: ${PORT_TAKEN} (full log: ${log})`);
	});

	it.each([
		["answers late", "0.6.0", { result: "done" }],
		["never answers", null, { result: "failed", reason: "0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s; an update to 0.7.0 has taken over since" }],
	])("leaves a later Install and restart unjudged and running when its own version %s", async (_how, version, expected) => {
		const update = join(cfg.workspaceDir, "state", "update");
		writeFileSync(join(update, "handoff.json"), JSON.stringify({ ...cfg, from: "0.6.0", to: "0.7.0", startedAt: 2_000 }));
		writeFileSync(join(update, "result.json"), "{}\n");
		const { d, launched, ran } = deps(() => version);
		expect(await runHandoff({ ...cfg, mode: "systemd" }, d)).toMatchObject(expected);
		expect([launched, ran]).toEqual([[], []]);
		expect(readHandoffResult(cfg.workspaceDir)).toBeNull();
		expect(pendingUpdate(cfg.workspaceDir, "0.7.0")).toEqual({ from: "0.6.0", to: "0.7.0", startedAt: "2000" });
	});

	it("leaves a later update alone when its own version never answers", async () => {
		const { d, launched, ran } = deps(() => null);
		const trial = { from: "0.6.0", to: "0.7.0", channel: "installer", startedAt: new Date(2_000).toISOString() };
		takeSnapshot(cfg.workspaceDir, trial);
		const result = await runHandoff({ ...cfg, mode: "systemd" }, d);
		expect(result).toMatchObject({
			result: "failed",
			reason: "0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s; an update to 0.7.0 has taken over since",
		});
		expect([launched, ran]).toEqual([[], []]);
		expect(readTrial(cfg.workspaceDir)).toEqual(trial);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.6.0", "bin"));
	});

	it.each([
		["starts its service again", "systemd", ["stop", "reset-failed", "start"]],
		["launches nothing", "terminal", []],
	] as const)("leaves a later update that committed while the service was being stopped, and %s", async (_how, mode, actions) => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.7.0");
		const { d, launched, ran } = deps(() => null);
		const takeOver = () => {
			takeSnapshot(cfg.workspaceDir, { from: "0.6.0", to: "0.7.0", channel: "installer", startedAt: new Date(2_000).toISOString() });
			commitUpdate(cfg.workspaceDir, "0.7.0");
			writeFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "written by 0.7.0");
		};
		const result = await runHandoff(
			{ ...cfg, mode },
			{
				...d,
				run: (argv) => {
					if (argv.includes("stop")) takeOver();
					return d.run(argv);
				},
				launch: (dir) => {
					launched.push(dir);
					const child = stoppable();
					return {
						...child,
						kill: () => {
							takeOver();
							child.kill();
						},
					};
				},
			},
		);
		expect(result).toMatchObject({
			result: "failed",
			reason: "0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s; an update to 0.7.0 has taken over since",
		});
		expect(ran.map((argv) => argv[2])).toEqual(actions);
		expect(launched).toEqual(mode === "terminal" ? [join(cfg.runtimeRoot, "0.6.0")] : []);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("written by 0.7.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.6.0", "bin"));
		expect(readOutcome(cfg.workspaceDir)).toMatchObject({ to: "0.7.0", result: "committed" });
		expect(existsSync(join(cfg.workspaceDir, WORKSPACE_LOCK_FILE))).toBe(false);
	});

	it("never quotes an error the log already held", async () => {
		writeFileSync(cfg.logPath, "ERROR: an earlier version's trouble\n");
		const { d } = deps(() => null, true);
		const result = await runHandoff(cfg, d);
		expect(result.reason).toBe(`0.6.0 exited before it was ready (full log: ${cfg.logPath})`);
	});

	it("a throwing launch of the new version fails the handoff without polling health, then restarts the previous version", async () => {
		const { d, launched } = deps(() => "0.6.0");
		const health = vi.fn(d.health);
		const launch = vi.fn((dir: string) => {
			launched.push(dir);
			if (dir.endsWith("0.6.0")) throw new Error("spawn EACCES");
			return stoppable();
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
			return stoppable();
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

	it("under launchd it unloads the agent, waits until launchd has let it go, then loads it again", async () => {
		const { d, ran } = deps(() => null);
		let closing = 2;
		const run = (argv: string[]) => d.run(argv) && (argv[1] !== "print" || closing-- > 0);
		const result = await runHandoff({ ...cfg, mode: "launchd", platform: "darwin" }, { ...d, run });
		const print = ["launchctl", "print", "gui/501/io.prismalens.server"];
		expect(ran).toEqual([
			["launchctl", "bootout", "gui/501/io.prismalens.server"],
			print,
			print,
			print,
			["launchctl", "bootstrap", "gui/501", serviceUnitPath("darwin")],
			["launchctl", "kickstart", "gui/501/io.prismalens.server"],
		]);
		expect(result.reason).not.toContain("bootstrap");
	});

	it("under launchd it tries again when launchd refuses to load the agent", async () => {
		const { d, ran } = deps(() => null);
		let refusals = 2;
		const run = (argv: string[]) => d.run(argv) && argv[1] !== "print" && (argv[1] !== "bootstrap" || refusals-- <= 0);
		const result = await runHandoff({ ...cfg, mode: "launchd", platform: "darwin" }, { ...d, run });
		expect(ran.filter((argv) => argv[1] === "bootstrap")).toHaveLength(3);
		expect(result.reason).not.toContain("bootstrap");
	});

	it.each([
		["systemd", "linux", "systemctl --user start prismalens.service"],
		["launchd", "darwin", `launchctl bootstrap gui/501 ${serviceUnitPath("darwin")}`],
	] as const)("records that %s would not start the previous version", async (mode, platform, command) => {
		const { d, ran } = deps(() => null);
		const run = (argv: string[]) => d.run(argv) && !["start", "bootstrap", "print"].some((verb) => argv.includes(verb));
		const result = await runHandoff({ ...cfg, mode, platform }, { ...d, run });
		expect(ran.map((argv) => argv.join(" "))).toContain(command);
		expect(result.reason?.endsWith(`; could not start the service again: ${command} failed`)).toBe(true);
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
	});

	it("under launchd it leaves the agent, the database and the new version alone once the agent runs another home", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		const plist = serviceUnitPath("darwin") as string;
		mkdirSync(dirname(plist), { recursive: true });
		const env = { PRISMALENS_HOME: "/another/home", PRISMALENS_PORT: "4000" };
		writeFileSync(plist, Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join("\n"));
		try {
			const { d, ran } = deps(() => null);
			const result = await runHandoff({ ...cfg, mode: "launchd", platform: "darwin" }, d);
			expect(ran).toEqual([]);
			expect(result.reason?.endsWith(`; ${plist} now runs another home, so it was left alone; the database and 0.6.0 were left in place`)).toBe(true);
			expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		} finally {
			rmSync(plist);
		}
	});

	/** The new version, as a live process that holds the workspace: this test's parent. */
	const holdWorkspace = () => {
		mkdirSync(join(cfg.workspaceDir, "run"), { recursive: true });
		const lock = join(cfg.workspaceDir, WORKSPACE_LOCK_FILE);
		writeFileSync(lock, JSON.stringify({ pid: process.ppid, port: 3999, startedAt: "2026-01-01T00:00:00.000Z" }));
		return lock;
	};

	it("leaves the database and the new version in place, and starts nothing, when the new version never lets go", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		holdWorkspace();
		const { d, launched } = deps(() => null);
		const kill = vi.fn();
		const result = await runHandoff(cfg, {
			...d,
			launch: (dir) => {
				d.launch(dir, cfg);
				return { exited: () => false, kill };
			},
		});
		expect(result.result).toBe("failed");
		expect(result.reason).toContain(
			`; Another PrismaLens process (pid ${process.ppid}, port 3999`,
		);
		expect(result.reason).toMatch(/; the database and 0\.6\.0 were left in place$/);
		expect(kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.6.0", "bin"));
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0")]);
		expect(readHandoffResult(cfg.workspaceDir)?.reason).toBe(result.reason);
	});

	it("restores once a new version that ignored the first stop is killed", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		const lock = holdWorkspace();
		const { d } = deps(() => null);
		const result = await runHandoff(cfg, {
			...d,
			launch: () => ({
				exited: () => !existsSync(lock) || JSON.parse(readFileSync(lock, "utf8")).pid === process.pid,
				kill: (signal) => signal === "SIGKILL" && rmSync(lock),
			}),
		});
		expect(result.reason).toContain("database restored from prismalens.a-b.2000.db");
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("before 0.6.0");
		expect(existsSync(lock)).toBe(false);
	});

	it("keeps the workspace until a new version that was still loading has exited, then starts the previous one", async () => {
		const { d } = deps(() => null);
		const lock = join(cfg.workspaceDir, WORKSPACE_LOCK_FILE);
		let stoppedAt = 0;
		const exited = () => stoppedAt > 0 && d.now() >= stoppedAt + 4_000;
		const heldWhileStopping: boolean[] = [];
		const previousStartedAfterExit: boolean[] = [];
		await runHandoff(cfg, {
			...d,
			sleep: async (ms) => {
				await d.sleep(ms);
				if (stoppedAt > 0) heldWhileStopping.push(existsSync(lock));
			},
			launch: (dir) => {
				if (dir.endsWith("0.5.1")) previousStartedAfterExit.push(exited());
				return {
					exited,
					kill: () => {
						stoppedAt = d.now();
					},
				};
			},
		});
		expect(previousStartedAfterExit).toEqual([true]);
		expect(new Set(heldWhileStopping)).toEqual(new Set([true]));
		expect(existsSync(lock)).toBe(false);
	});

	it("starts the new version again when the backup can't be copied, since only it can open the database", async () => {
		writeFileSync(join(cfg.workspaceDir, "data", "backups", "prismalens.a-b.2000.db"), "before 0.6.0");
		mkdirSync(join(cfg.workspaceDir, "data", "prismalens.db.restore.tmp", "in the way"), { recursive: true });
		const { d, launched } = deps(() => null);
		const result = await runHandoff(cfg, d);
		expect(result.reason).toMatch(/; the database and 0\.6\.0 were left in place$/);
		expect(readFileSync(join(cfg.workspaceDir, "data", "prismalens.db"), "utf8")).toBe("migrated by 0.6.0");
		expect(readFileSync(join(cfg.binDir, "pl"), "utf8")).toContain(join(cfg.runtimeRoot, "0.6.0", "bin"));
		expect(launched).toEqual([join(cfg.runtimeRoot, "0.6.0"), join(cfg.runtimeRoot, "0.6.0")]);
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
			"0.6.0 didn't answer on http://127.0.0.1:3999/api/instance within 5s; the supervisor (pid 7) didn't stop; the database and 0.6.0 were left in place",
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
				return stoppable();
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

	it("switches a wrapper that finds the runtime from its own folder, as the Windows installer writes it", () => {
		const wrapper = (v: string) => `@echo off\r\n"%~dp0..${sep}${join("runtime", v, "bin", "pl.cmd")}" %*\r\n`;
		writeFileSync(join(cfg.binDir, "pl.cmd"), wrapper("0.6.0"));
		expect(switchWrappers(cfg.binDir, cfg.runtimeRoot, "0.6.0", "0.5.1", join(root, "data"))).toBeNull();
		expect(readFileSync(join(cfg.binDir, "pl.cmd"), "utf8")).toBe(wrapper("0.5.1"));
	});

	it("refuses a runtime that is gone", () => {
		expect(switchWrappers(cfg.binDir, cfg.runtimeRoot, "0.6.0", "0.4.0", root)).toContain("gone");
	});
});

describe("stageBackup", () => {
	it("restores the newest eligible backup and removes SQLite sidecars", async () => {
		const data = join(cfg.workspaceDir, "data");
		writeFileSync(join(data, "backups", "prismalens.20260301_z-20260401_y.1000.db"), "older");
		writeFileSync(join(data, "backups", "prismalens.20260101_a-20260201_b.2000.db"), "newer");
		writeFileSync(join(data, "prismalens.db-wal"), "wal");
		writeFileSync(join(data, "prismalens.db-shm"), "shm");
		expect(await stageBackup(cfg.workspaceDir, 1000)).toBe("prismalens.20260101_a-20260201_b.2000.db");
		expect(await completePendingRestore(join(data, "prismalens.db"))).toBe(true);
		expect(readFileSync(join(data, "prismalens.db"), "utf8")).toBe("newer");
		expect(existsSync(join(data, "prismalens.db-wal"))).toBe(false);
		expect(existsSync(join(data, "prismalens.db-shm"))).toBe(false);
	});
	it("stages nothing when no backup is newer than the install", async () => {
		expect(await stageBackup(cfg.workspaceDir, 1_000)).toBeNull();
		expect(await completePendingRestore(join(cfg.workspaceDir, "data", "prismalens.db"))).toBe(false);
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
