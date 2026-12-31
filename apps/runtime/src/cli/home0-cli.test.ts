// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	buildPlan,
	carriedNetwork,
	renderLaunchdPlist,
	renderSystemdUnit,
} from "./service-unit.js";

const CLI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BIN_TS = join(CLI_DIR, "bin", "prismalens.ts");
const TSX_IMPORT = pathToFileURL(
	createRequire(import.meta.url).resolve("tsx"),
).href;

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-cli-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function runCli(
	args: string[],
	extraEnv: Record<string, string | undefined> = {},
	cwd = scratch,
) {
	const userHome = join(scratch, "user");
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (v === undefined) continue;
		if (
			k === "VITEST" ||
			k === "JEST_WORKER_ID" ||
			k === "PRISMALENS_TEST_ROOT" ||
			k === "PRISMALENS_WORKSPACE_DIR" ||
			k === "PRISMALENS_HOME" ||
			k === "PRISMALENS_INSTALL_DIR"
		) {
			continue;
		}
		env[k] = v;
	}
	env.CONSOLA_LEVEL = "3";
	env.HOME = userHome;
	env.USERPROFILE = userHome;
	env.APPDATA = join(scratch, "appdata");
	env.LOCALAPPDATA = join(scratch, "localappdata");
	env.XDG_CONFIG_HOME = join(scratch, "xdg-config");
	env.XDG_DATA_HOME = join(scratch, "xdg-data");
	env.XDG_STATE_HOME = join(scratch, "xdg-state");
	env.XDG_CACHE_HOME = join(scratch, "xdg-cache");
	for (const [k, v] of Object.entries(extraEnv)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}
	return spawnSync(process.execPath, ["--import", TSX_IMPORT, BIN_TS, ...args], {
		cwd,
		env,
		encoding: "utf8",
		timeout: 15_000,
		windowsHide: true,
	});
}

const COMMANDS = [
	["up"],
	["doctor"],
	["pair"],
	["service", "status"],
	["upgrade"],
	["reset", "--yes"],
] as const;

describe("HOME0: CLI bin precedence and refusals (§2, §3, §9.2)", () => {
	it("doctor reports a file home with its fix and leaves the file unchanged", () => {
		const file = join(scratch, "doctor-file");
		writeFileSync(file, "untouched");
		const result = runCli(["doctor", "--home", file]);
		expect(result.status).toBe(1);
		expect(`${result.stdout}${result.stderr}`).toContain(`${file} is a file, not a folder; choose a folder with --home or PRISMALENS_HOME. Nothing was changed.`);
		expect(readFileSync(file, "utf8")).toBe("untouched");
	}, 15_000);

	it.each(COMMANDS)(
		"refuses --workspace <dir> (R4) on `%s` with exit 1",
		(...cmd) => {
			const ws = join(scratch, "ws-arg");
			const r = runCli([...cmd, "--workspace", ws]);
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				"--workspace was replaced by --home in 0.6.0; pass --home <same folder>",
			);
		},
		15_000,
	);

	it.each(COMMANDS)(
		"refuses --workspace=<dir> (R4) on `%s` with exit 1",
		(...cmd) => {
			const ws = join(scratch, "ws-eq");
			const r = runCli([...cmd, `--workspace=${ws}`]);
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				"--workspace was replaced by --home in 0.6.0; pass --home <same folder>",
			);
		},
		15_000,
	);

	it.each(COMMANDS)(
		"refuses PRISMALENS_WORKSPACE_DIR (R1) on `%s` with exit 1",
		(...cmd) => {
			const oldWs = join(scratch, "old-ws");
			const r = runCli([...cmd], { PRISMALENS_WORKSPACE_DIR: oldWs });
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				`PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${oldWs}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
			);
		},
		15_000,
	);

	it(
		"refuses relative PRISMALENS_HOME (R2) with exit 1",
		() => {
			const r = runCli(["doctor"], { PRISMALENS_HOME: "rel/home" });
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				'PRISMALENS_HOME must be an absolute path, got "rel/home"',
			);
		},
		15_000,
	);

	it.each(COMMANDS)(
		"refuses --home overlapping I (R3) on `%s` with exit 1",
		(...cmd) => {
			const install = join(scratch, "overlap-install");
			const r = runCli([...cmd, "--home", install], {
				PRISMALENS_INSTALL_DIR: install,
			});
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				`The home (${install}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
			);
		},
		15_000,
	);

	it.each(["--home", "--home="] as const)(
		"resolves relative %s from cwd and overrides PRISMALENS_HOME",
		(flag) => {
			const cwd = mkdtempSync(join(scratch, "cwd-"));
			const rel = "sub-home";
			const expectedAbs = resolve(cwd, rel);
			// A child reports its cwd as the OS does (macOS: /private/var for a /var tmpdir);
			// the CLI resolves a relative --home against that, not against the path given to spawn.
			const childCwd = spawnSync(process.execPath, ["-p", "process.cwd()"], {
				cwd,
				encoding: "utf8",
				windowsHide: true,
			});
			expect(childCwd.status).toBe(0);
			const expectedHome = resolve(childCwd.stdout.trim(), rel);
			const otherEnvHome = join(scratch, "ignored-env-home");
			const arg = flag === "--home=" ? `--home=${rel}` : ["--home", rel];
			const args = Array.isArray(arg)
				? ["reset", "--yes", ...arg]
				: ["reset", "--yes", arg];
			const r = runCli(
				args,
				{
					PRISMALENS_HOME: otherEnvHome,
					PRISMALENS_INSTALL_DIR: expectedAbs,
				},
				cwd,
			);
			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				`The home (${expectedHome}) and the install folder (${expectedAbs}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
			);
		},
		15_000,
	);

	it(
		"refuses pl reset --yes under Vitest when PRISMALENS_TEST_ROOT is unset (R8) with exit 1 and keeps seeded homes byte-identical",
		() => {
			const caseDir = mkdtempSync(join(scratch, "reset-r8-"));
			const userDir = join(caseDir, "user");
			const dotHome = join(userDir, ".prismalens");
			const envHome = join(caseDir, "env-home");
			const dbBytes = Buffer.from("sqlite-placeholder-r8\n");
			const sentinelBytes = Buffer.from("keep-me-r8\n");
			mkdirSync(dotHome, { recursive: true });
			mkdirSync(envHome, { recursive: true });
			writeFileSync(join(dotHome, "prismalens.db"), dbBytes);
			writeFileSync(join(dotHome, "sentinel.txt"), sentinelBytes);
			writeFileSync(join(envHome, "prismalens.db"), dbBytes);
			writeFileSync(join(envHome, "sentinel.txt"), sentinelBytes);

			const r = runCli(["reset", "--yes"], {
				HOME: userDir,
				USERPROFILE: userDir,
				APPDATA: join(caseDir, "appdata"),
				LOCALAPPDATA: join(caseDir, "localappdata"),
				XDG_CONFIG_HOME: join(caseDir, "xdg-config"),
				XDG_DATA_HOME: join(caseDir, "xdg-data"),
				XDG_STATE_HOME: join(caseDir, "xdg-state"),
				XDG_CACHE_HOME: join(caseDir, "xdg-cache"),
				VITEST: "1",
				PRISMALENS_HOME: envHome,
				PRISMALENS_TEST_ROOT: undefined,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"tests must run under the harness run root (PRISMALENS_TEST_ROOT unset); add vitest.home.global.mts to globalSetup and vitest.home.setup.mts to setupFiles in this project's Vitest config",
			);
			expect(readFileSync(join(dotHome, "prismalens.db"))).toEqual(dbBytes);
			expect(readFileSync(join(dotHome, "sentinel.txt"))).toEqual(
				sentinelBytes,
			);
			expect(readFileSync(join(envHome, "prismalens.db"))).toEqual(dbBytes);
			expect(readFileSync(join(envHome, "sentinel.txt"))).toEqual(
				sentinelBytes,
			);
		},
		15_000,
	);

	it(
		"refuses pl reset --yes under Vitest with PRISMALENS_TEST_ROOT set and PRISMALENS_HOME unset (R6) with exit 1 and keeps seeded .prismalens byte-identical",
		() => {
			const caseDir = mkdtempSync(join(scratch, "reset-r6-"));
			const userDir = join(caseDir, "user");
			const runRoot = join(caseDir, "run-root");
			const dotHome = join(userDir, ".prismalens");
			const dbBytes = Buffer.from("sqlite-placeholder-r6\n");
			const sentinelBytes = Buffer.from("keep-me-r6\n");
			mkdirSync(dotHome, { recursive: true });
			mkdirSync(runRoot, { recursive: true });
			writeFileSync(join(dotHome, "prismalens.db"), dbBytes);
			writeFileSync(join(dotHome, "sentinel.txt"), sentinelBytes);

			const r = runCli(["reset", "--yes"], {
				HOME: userDir,
				USERPROFILE: userDir,
				APPDATA: join(caseDir, "appdata"),
				LOCALAPPDATA: join(caseDir, "localappdata"),
				XDG_CONFIG_HOME: join(caseDir, "xdg-config"),
				XDG_DATA_HOME: join(caseDir, "xdg-data"),
				XDG_STATE_HOME: join(caseDir, "xdg-state"),
				XDG_CACHE_HOME: join(caseDir, "xdg-cache"),
				VITEST: "1",
				PRISMALENS_TEST_ROOT: runRoot,
				PRISMALENS_HOME: undefined,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"tests must set PRISMALENS_HOME to a temporary directory",
			);
			expect(readFileSync(join(dotHome, "prismalens.db"))).toEqual(dbBytes);
			expect(readFileSync(join(dotHome, "sentinel.txt"))).toEqual(
				sentinelBytes,
			);
		},
		15_000,
	);

	it(
		"refuses pl reset --yes under Vitest when PRISMALENS_HOME is outside PRISMALENS_TEST_ROOT (R7) with exit 1 and keeps seeded folders byte-identical",
		() => {
			const caseDir = mkdtempSync(join(scratch, "reset-r7-"));
			const userDir = join(caseDir, "user");
			const runRoot = join(caseDir, "run-root");
			const dotHome = join(userDir, ".prismalens");
			const outsideHome = join(caseDir, "outside-home");
			const dbBytes = Buffer.from("sqlite-placeholder-r7\n");
			const sentinelBytes = Buffer.from("keep-me-r7\n");
			mkdirSync(dotHome, { recursive: true });
			mkdirSync(runRoot, { recursive: true });
			mkdirSync(outsideHome, { recursive: true });
			writeFileSync(join(dotHome, "prismalens.db"), dbBytes);
			writeFileSync(join(dotHome, "sentinel.txt"), sentinelBytes);
			writeFileSync(join(outsideHome, "prismalens.db"), dbBytes);
			writeFileSync(join(outsideHome, "sentinel.txt"), sentinelBytes);

			const r = runCli(["reset", "--yes"], {
				HOME: userDir,
				USERPROFILE: userDir,
				APPDATA: join(caseDir, "appdata"),
				LOCALAPPDATA: join(caseDir, "localappdata"),
				XDG_CONFIG_HOME: join(caseDir, "xdg-config"),
				XDG_DATA_HOME: join(caseDir, "xdg-data"),
				XDG_STATE_HOME: join(caseDir, "xdg-state"),
				XDG_CACHE_HOME: join(caseDir, "xdg-cache"),
				VITEST: "1",
				PRISMALENS_TEST_ROOT: runRoot,
				PRISMALENS_HOME: outsideHome,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				`tests must keep PRISMALENS_HOME inside the run root ${runRoot}, got ${outsideHome}`,
			);
			expect(readFileSync(join(dotHome, "prismalens.db"))).toEqual(dbBytes);
			expect(readFileSync(join(dotHome, "sentinel.txt"))).toEqual(
				sentinelBytes,
			);
			expect(readFileSync(join(outsideHome, "prismalens.db"))).toEqual(dbBytes);
			expect(readFileSync(join(outsideHome, "sentinel.txt"))).toEqual(
				sentinelBytes,
			);
		},
		15_000,
	);
});

describe("HOME0: pl service install unit carries PRISMALENS_HOME and PRISMALENS_INSTALL_DIR (§4, §9.5)", () => {
	it("buildPlan writes absolute PRISMALENS_HOME and renders it in systemd and launchd units", () => {
		const absHome = resolve(scratch, "svc-home");
		const installDir = resolve(scratch, "svc-install");
		const plan = buildPlan({
			launcher: "/usr/local/bin/pl",
			workspace: absHome,
			home: absHome,
			port: 3170,
			path: "/usr/local/bin:/usr/bin",
			env: { PRISMALENS_INSTALL_DIR: installDir },
		} as Parameters<typeof buildPlan>[0]);

		expect(plan.env.PRISMALENS_HOME).toBe(absHome);
		expect(plan.env.PRISMALENS_WORKSPACE_DIR).toBeUndefined();
		expect(plan.env.PRISMALENS_INSTALL_DIR).toBe(installDir);

		const systemd = renderSystemdUnit(plan);
		expect(systemd).toContain(
			`Environment="PRISMALENS_HOME=${absHome.replaceAll("\\", "\\\\")}"`,
		);
		expect(systemd).toContain(
			`Environment="PRISMALENS_INSTALL_DIR=${installDir.replaceAll("\\", "\\\\")}"`,
		);

		const launchd = renderLaunchdPlist(plan, "/Users/u");
		expect(launchd).toContain(
			`<key>PRISMALENS_HOME</key>\n    <string>${absHome}</string>`,
		);
		expect(launchd).toContain(
			`<key>PRISMALENS_INSTALL_DIR</key>\n    <string>${installDir}</string>`,
		);
	});

	it("carriedNetwork carries PRISMALENS_INSTALL_DIR instead of PRISMALENS_LAUNCHER_DIR", () => {
		const res = carriedNetwork({
			PRISMALENS_INSTALL_DIR: "rel-install",
			PRISMALENS_LAUNCHER_DIR: "rel-old-launcher",
		});
		expect(res.env.PRISMALENS_INSTALL_DIR).toBe(resolve("rel-install"));
		expect(res.env.PRISMALENS_LAUNCHER_DIR).toBeUndefined();
	});
});

function snapshot(dir: string, rel = ""): Record<string, string> {
	const out: Record<string, string> = {};
	for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
		const at = rel === "" ? entry.name : `${rel}/${entry.name}`;
		if (entry.isDirectory()) Object.assign(out, snapshot(dir, at));
		else out[at] = readFileSync(join(dir, at)).toString("base64");
	}
	return out;
}

describe("HOME0: CLI bin review fixes (PR #1422)", () => {
	it.skipIf(process.platform === "win32")(
		"pl reset --yes --home '<dir>/victim\\' keeps the sibling <dir>/victim and its prismalens.db on POSIX (the backslash is part of the name)",
		() => {
			const dir = mkdtempSync(join(scratch, "backslash-"));
			const victim = join(dir, "victim");
			mkdirSync(victim);
			writeFileSync(join(victim, "prismalens.db"), "victim-db\n");
			writeFileSync(join(victim, "keep.txt"), "victim-keep\n");
			const before = snapshot(victim);

			const r = runCli(["reset", "--yes", "--home", `${victim}\\`]);

			expect(r.status).toBe(1);
			expect(`${r.stdout}${r.stderr}`).toContain(
				`${victim}\\ does not exist; nothing to reset`,
			);
			expect(existsSync(join(victim, "prismalens.db"))).toBe(true);
			expect(snapshot(victim)).toEqual(before);
		},
		15_000,
	);

	it.skipIf(process.platform === "win32")(
		"pl reset --yes --home '<dir>/victim\\' deletes only the folder literally named victim\\ and leaves the existing sibling <dir>/victim byte-identical on POSIX",
		() => {
			const dir = mkdtempSync(join(scratch, "backslash-both-"));
			const victim = join(dir, "victim");
			const selected = `${victim}\\`;
			for (const home of [victim, selected]) {
				mkdirSync(home);
				writeFileSync(join(home, "home.json"), JSON.stringify({ format: 1, instanceId: "b819e824-17da-4a70-9f93-cc4bc1e8073d", port: 6473, createdBy: "0.6.0+source", createdAt: "2026-01-01T00:00:00.000Z" }));
				writeFileSync(join(home, "prismalens.db"), `db-of-${home}\n`);
				writeFileSync(join(home, "keep.txt"), `marker-of-${home}\n`);
			}
			const before = snapshot(victim);

			const r = runCli(["reset", "--yes", "--home", selected]);

			expect(r.status).toBe(0);
			expect(existsSync(selected)).toBe(false);
			expect(snapshot(victim)).toEqual(before);
			expect(Object.keys(before).sort()).toEqual([
				"home.json",
				"keep.txt",
				"prismalens.db",
			]);
		},
		15_000,
	);

	it.each([
		["--home=", ["--home="]],
		['--home ""', ["--home", ""]],
	] as const)(
		"pl reset --yes %s exits 1 with the empty-value message before any command runs and leaves the seeded PRISMALENS_HOME byte-identical",
		(_name, homeArgs) => {
			const seeded = mkdtempSync(join(scratch, "empty-home-"));
			writeFileSync(join(seeded, "prismalens.db"), "seeded-db\n");
			writeFileSync(join(seeded, "instance.json"), '{"port":6480}\n');
			const before = snapshot(seeded);

			const r = runCli(["reset", "--yes", ...homeArgs], {
				PRISMALENS_HOME: seeded,
			});

			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"--home needs a folder, got an empty value",
			);
			expect(r.stdout).not.toContain("Deleted");
			expect(snapshot(seeded)).toEqual(before);
		},
		15_000,
	);
});


describe("0.5 home at the CLI bin", () => {
	const legacyMessage = (home: string) => `${home} holds a PrismaLens 0.5 workspace, which 0.6.0 doesn't open. Nothing was changed. To start fresh, move it aside with "pl reset --set-aside" (renames it to ${home}-0.5-<yyyymmdd>), or set PRISMALENS_HOME to another folder. To keep using it, install PrismaLens 0.5 again.`;
	it.each(["doctor", "up"])("%s refuses a 0.5 home without changing its bytes", (command) => {
		const home = mkdtempSync(join(scratch, "legacy-"));
		writeFileSync(join(home, "prismalens.db"), Buffer.from([0, 1, 255]));
		writeFileSync(join(home, "instance.json"), "old instance\n");
		const before = snapshot(home);
		const r = runCli([command, "--home", home]);
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe(`[error] ${legacyMessage(home)}`);
		expect(snapshot(home)).toEqual(before);
	}, 15_000);
	it("set-aside moves every byte to the UTC-dated name", () => {
		const home = mkdtempSync(join(scratch, "move-"));
		mkdirSync(join(home, "nested"));
		writeFileSync(join(home, "prismalens.db"), Buffer.from([0, 1, 255]));
		writeFileSync(join(home, "nested", "data"), "preserved\n");
		const before = snapshot(home);
		const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
		const target = `${home}-0.5-${day}`;
		const r = runCli(["reset", "--set-aside", "--home", home]);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`.trim()).toContain(`Moved ${home} to ${target}. The next \`pl up\` starts a new home.`);
		expect(existsSync(home)).toBe(false);
		expect(snapshot(target)).toEqual(before);
	}, 15_000);
	it("set-aside refuses an unreadable 0.5 lock and preserves the home", () => {
		const home = mkdtempSync(join(scratch, "unreadable-"));
		const lock = join(home, "prismalens.lock");
		writeFileSync(lock, "{");
		const before = snapshot(home);
		const r = runCli(["reset", "--set-aside", "--home", home]);
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe(`[error] ${lock} can't be read, so it's unknown whether PrismaLens 0.5 is running on ${home}; quit PrismaLens 0.5, delete that file, and try again. Nothing was changed.`);
		expect(snapshot(home)).toEqual(before);
	}, 15_000);
	it("set-aside refuses a live 0.5 lock and keeps the home unchanged", () => {
		const home = mkdtempSync(join(scratch, "live-"));
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true });
		try {
			if (child.pid === undefined) throw new Error("Could not start lock owner");
			writeFileSync(join(home, "prismalens.lock"), JSON.stringify({ pid: child.pid, port: 6473, startedAt: new Date().toISOString() }));
			const before = snapshot(home);
			const r = runCli(["reset", "--set-aside", "--home", home]);
			expect(r.status).toBe(1);
			expect(r.stderr.trim()).toBe(`[error] PrismaLens 0.5 is running on ${home} (pid ${child.pid}); quit PrismaLens 0.5 first. Nothing was changed.`);
			expect(snapshot(home)).toEqual(before);
		} finally { child.kill(); }
	}, 15_000);
	it("set-aside refuses an existing destination and keeps both homes unchanged", () => {
		const home = mkdtempSync(join(scratch, "collision-"));
		writeFileSync(join(home, "prismalens.db"), "legacy");
		const target = `${home}-0.5-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
		mkdirSync(target);
		writeFileSync(join(target, "keep"), "destination");
		const before = snapshot(home);
		const targetBefore = snapshot(target);
		const r = runCli(["reset", "--set-aside", "--home", home]);
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe(`[error] ${target} already exists; move or rename it first. Nothing was changed.`);
		expect(snapshot(home)).toEqual(before);
		expect(snapshot(target)).toEqual(targetBefore);
	}, 15_000);
	it("set-aside refuses a non-0.5 home without changing it", () => {
		const home = mkdtempSync(join(scratch, "current-"));
		writeFileSync(join(home, "home.json"), '{"format":1}');
		const before = snapshot(home);
		const r = runCli(["reset", "--set-aside", "--home", home]);
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe(`[error] ${home} doesn't hold a PrismaLens 0.5 workspace; --set-aside only moves one of those. Nothing was changed.`);
		expect(snapshot(home)).toEqual(before);
	}, 15_000);
});
