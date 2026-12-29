// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl upgrade` with a background service, run as the command. The service manager, installs and
// the health endpoint are faked; the service file, snapshot and outcome are real files.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { runCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	workspace: "",
	installDir: "",
	unitPath: "",
	channel: "npm",
	kind: "systemd",
	runAction: vi.fn(async (..._args: unknown[]) => true),
	spawnSync: vi.fn(() => ({ status: 0 })),
	log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), success: vi.fn(), start: vi.fn() },
}));

vi.mock("consola", () => ({ default: h.log, consola: h.log }));
vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
	spawnSync: h.spawnSync,
}));
vi.mock("./version.js", () => ({ cliVersion: () => "0.5.6" }));
vi.mock("./service.js", async (original) => ({
	...(await original<typeof import("./service.js")>()),
	runAction: h.runAction,
	serviceFailed: async () => false,
	lockReleased: async () => {},
}));
vi.mock("../host/config/index.js", async (original) => ({
	...(await original<typeof import("../host/config/index.js")>()),
	installChannel: () => h.channel,
	updateOwner: () => h.channel,
	installerDataDir: () => h.installDir,
	getAppDataDir: () => h.workspace,
	serviceManagerKind: () => h.kind,
	installedService: () => ({ unitPath: h.unitPath, workspace: h.workspace, port: 6473 }),
}));

import { readHomeMarker, type WindowsServiceUnit, WORKSPACE_LOCK_FILE } from "../host/config/index.js";
import { openTestHome } from "../../../../vitest.home.fixture.mjs";
import upgrade, { foreignService } from "./upgrade.js";
import { readOutcome, SNAPSHOT_DIR, takeSnapshot } from "./upgrade-trial.js";

const db = () => join(h.workspace, "data", "prismalens.db");

/** The installer's receipt and a service file that runs `program`. */
function installerWith(program: (binDir: string) => string[]) {
	const binDir = join(h.installDir, "bin");
	writeFileSync(join(h.installDir, "receipt"), `version=0.5.6\r\nbin_dir=${binDir}\r\n`);
	const unit: WindowsServiceUnit = {
		manager: "schtasks",
		task: "PrismaLens-test",
		token: "secret",
		workspace: h.workspace,
		port: 6473,
		program: program(binDir),
		args: ["up", "--no-open"],
		env: {},
		logPath: join(h.workspace, "logs", "service.log"),
	};
	writeFileSync(h.unitPath, JSON.stringify(unit));
	return binDir;
}

beforeEach(() => {
	h.workspace = mkdtempSync(join(tmpdir(), "pl-upsvc-"));
	h.installDir = mkdtempSync(join(tmpdir(), "pl-upsvc-install-"));
	h.unitPath = join(h.installDir, "service.json");
	openTestHome(h.workspace);
	mkdirSync(join(h.workspace, "data"), { recursive: true });
	writeFileSync(db(), "old-db");
	vi.clearAllMocks();
	vi.stubEnv("PRISMALENS_RELEASE_BASE_URL", "https://downloads.example");
	vi.stubEnv("PRISMALENS_UPDATE_CHANNEL", "");
	vi.stubEnv("PRISMALENS_LAUNCHER", "");
	vi.stubEnv("PRISMALENS_LAUNCHER_NODE", "");
	vi.stubEnv("PRISMALENS_LAUNCHER_VERSION", "");
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`exit ${code}`);
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	rmSync(h.workspace, { recursive: true, force: true });
	rmSync(h.installDir, { recursive: true, force: true });
});

describe("pl upgrade rolling back a service trial", () => {
	/** An unfinished 0.5.6 to 0.5.7 trial, with `/api/instance` answering as `version` once 0.5.7 is judged. */
	async function settleLeftover(version: string | null) {
		h.channel = "npm";
		h.kind = "systemd";
		takeSnapshot(h.workspace, { from: "0.5.6", to: "0.5.7", channel: "npm", startedAt: "t" });
		writeFileSync(db(), "new-db");
		const instanceId = readHomeMarker(h.workspace)?.instanceId;
		const health = vi.fn(async () => {
			if (version === null) throw new TypeError("fetch failed");
			return Response.json({ instanceId, version });
		});
		vi.stubGlobal("fetch", health);
		await expect(
			runCommand(upgrade, { rawArgs: ["--version", "0.9.0", "--trial-seconds", "0.05"] }),
		).rejects.toThrow("exit 1");
		return { health };
	}

	const actions = () => h.runAction.mock.calls.map((call) => call[1]);

	it.each([
		["nothing answers", null],
		["another version answers", "0.5.5"],
	])("ends restored-only, not rolled-back, when 0.5.6 starts but %s", async (_how, version) => {
		await settleLeftover(version);

		expect(readOutcome(h.workspace)).toMatchObject({
			from: "0.5.6",
			to: "0.5.7",
			result: "restored-only",
			restored: true,
			reason: expect.stringMatching(/; 0\.5\.6 didn't start again, so the service is stopped$/),
		});
		expect(readFileSync(db(), "utf8")).toBe("old-db");
		expect(actions()).toEqual(["start", "stop", "start"]);
		// Waits out the real health watch, about 2 s.
	}, 10_000);

	it("ends rolled-back once /api/instance answers as 0.5.6 for this home", async () => {
		const { health } = await settleLeftover("0.5.6");

		expect(readOutcome(h.workspace)).toMatchObject({
			from: "0.5.6",
			to: "0.5.7",
			result: "rolled-back",
			restored: true,
			reason: "no healthy 0.5.7 in time: http://127.0.0.1:6473 answers as 0.5.6",
		});
		expect(readFileSync(db(), "utf8")).toBe("old-db");
		expect(actions()).toEqual(["start", "stop", "start"]);
		// Two asks judge 0.5.7, before and after the only wait; the last confirms 0.5.6 after it started.
		expect(health).toHaveBeenCalledTimes(3);
	});
});

describe("pl upgrade finding a rollback cut short", () => {
	it("leaves the database alone and says who has the home while another process holds it", async () => {
		h.channel = "npm";
		h.kind = "systemd";
		takeSnapshot(h.workspace, { from: "0.5.6", to: "0.5.7", channel: "npm", startedAt: "t" });
		writeFileSync(join(h.workspace, SNAPSHOT_DIR, "RESTORE"), "");
		writeFileSync(db(), "written since");
		mkdirSync(join(h.workspace, "run"), { recursive: true });
		writeFileSync(
			join(h.workspace, WORKSPACE_LOCK_FILE),
			JSON.stringify({ pid: process.ppid, port: 6473, startedAt: "2026-01-01T00:00:00.000Z" }),
		);
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302 })));

		await expect(runCommand(upgrade, { rawArgs: ["--version", "0.9.0"] })).rejects.toThrow("exit 1");

		expect(h.log.error.mock.calls).toEqual([[expect.stringContaining(`(pid ${process.ppid}, port 6473,`)]]);
		expect(readFileSync(db(), "utf8")).toBe("written since");
		expect(h.runAction).not.toHaveBeenCalled();
	});
});

describe("foreignService", () => {
	const config = async () => await import("../host/config/index.js");

	beforeEach(() => {
		h.channel = "installer";
	});

	it("is null when the task runs this installer's own pl.cmd, in any case", async () => {
		// windowsProgram joins with backslashes on every host.
		installerWith((binDir) => [win32.join(binDir, "pl.cmd").toUpperCase()]);
		expect(foreignService(await config(), h.unitPath)).toBe(null);
	});

	it.each([
		[["C:\\other\\bin\\pl.cmd"], "C:\\other\\bin\\pl.cmd"],
		[["C:\\node\\node.exe", "C:\\npm\\launcher.js"], "C:\\node\\node.exe C:\\npm\\launcher.js"],
	])("names the program %j that another install's task runs", async (program, named) => {
		installerWith(() => program);
		expect(foreignService(await config(), h.unitPath)).toBe(named);
	});

	it("is null for a unit file that isn't a Windows one, or none", async () => {
		installerWith(() => ["C:\\other\\bin\\pl.cmd"]);
		writeFileSync(h.unitPath, '[Service]\nEnvironment="PRISMALENS_HOME=/h"\n');
		expect(foreignService(await config(), h.unitPath)).toBe(null);
		expect(foreignService(await config(), join(h.installDir, "absent.json"))).toBe(null);
	});

	it("makes pl upgrade on Windows exit 1, naming it, before stopping or installing anything", async () => {
		h.kind = "schtasks";
		installerWith(() => ["C:\\other\\bin\\pl.cmd"]);
		vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 302 })));

		await expect(
			runCommand(upgrade, { rawArgs: ["--version", "0.9.0", "--trial-seconds", "0.05"] }),
		).rejects.toThrow("exit 1");

		expect(h.log.error.mock.calls).toEqual([
			[
				"The background service runs C:\\other\\bin\\pl.cmd, not this pl, so this upgrade would leave it on its version. Upgrade with that copy, or point the service here first with: pl service install",
			],
		]);
		expect(h.runAction).not.toHaveBeenCalled();
		expect(h.spawnSync).not.toHaveBeenCalled();
		expect(readOutcome(h.workspace)).toBe(null);
	});
});
