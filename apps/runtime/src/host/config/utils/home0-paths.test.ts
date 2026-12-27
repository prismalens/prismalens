// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path, { dirname, join, parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import * as config from "../index.js";

const REPO_ROOT = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../../../..",
);

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-paths-"));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function expectHomePathsError(fn: () => unknown, expectedMessage: string) {
	let caught: unknown;
	try {
		fn();
	} catch (error) {
		caught = error;
	}
	expect(caught).toMatchObject({
		name: "HomePathsError",
		message: expectedMessage,
	});
}

describe("HOME0: @prismalens/config homePaths API and exports (§2, §3, §4)", () => {
	it("exports HomePathsError, RETIRED_WORKSPACE_VAR, TEST_HOME_MESSAGE, and message helpers matching the spec", () => {
		expect(config.RETIRED_WORKSPACE_VAR).toBe("PRISMALENS_WORKSPACE_DIR");
		expect(config.TEST_HOME_MESSAGE).toBe(
			"tests must set PRISMALENS_HOME to a temporary directory",
		);
		expect(config.retiredWorkspaceMessage("/old/ws")).toBe(
			"PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to /old/ws; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default",
		);
		expect(config.relativeHomeMessage("rel/home")).toBe(
			'PRISMALENS_HOME must be an absolute path, got "rel/home"',
		);
		expect(config.overlapMessage("/a/home", "/a")).toBe(
			"The home (/a/home) and the install folder (/a) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.",
		);
		expect(config.testRootMessage("/outside", "/run-root")).toBe(
			"tests must keep PRISMALENS_HOME inside the run root /run-root, got /outside",
		);
		const err = new config.HomePathsError("boom");
		expect(err.name).toBe("HomePathsError");
		expect(err.message).toBe("boom");
	});

	it("sourceCheckout finds the monorepo root from the config module and returns null for an unrelated temp dir", () => {
		const outside = mkdtempSync(join(scratch, "no-repo-"));
		expect(realpathSync(config.sourceCheckout() as string)).toBe(
			realpathSync(REPO_ROOT),
		);
		expect(config.sourceCheckout(outside)).toBeNull();
	});

	it("devHome computes <user>/.prismalens-dev/<basename>-<sha8> for posix and win32 path implementations", () => {
		const posixCheckout = "/work/my-prismalens";
		const posixHash = createHash("sha256")
			.update(posixCheckout)
			.digest("hex")
			.slice(0, 8);
		expect(config.devHome("/home/alice", posixCheckout, path.posix)).toBe(
			`/home/alice/.prismalens-dev/my-prismalens-${posixHash}`,
		);

		const winCheckout = "C:\\work\\my-prismalens";
		const winHash = createHash("sha256")
			.update(winCheckout)
			.digest("hex")
			.slice(0, 8);
		expect(config.devHome("C:\\Users\\alice", winCheckout, path.win32)).toBe(
			`C:\\Users\\alice\\.prismalens-dev\\my-prismalens-${winHash}`,
		);
	});

	it("homePaths uses PRISMALENS_HOME, drops trailing separator, sets desktopProfile, logs, npmDir, and agentInstance", () => {
		const base = mkdtempSync(join(scratch, "explicit-"));
		const home = join(base, "my-home");
		const install = join(base, "my-install");
		const res = config.homePaths(
			{
				PRISMALENS_HOME: `${home}${path.sep}`,
				PRISMALENS_INSTALL_DIR: install,
			},
			process.platform,
			{ packed: true, homedir: join(base, "user") },
		);

		expect(res.home).toBe(home);
		expect(res.installDir).toBe(install);
		expect(res.npmDir).toBe(join(install, "npm"));
		expect(res.logs).toBe(join(home, "logs"));
		expect(res.desktopProfile).toBe(join(home, "desktop"));
		expect(res.agentInstance("inst-123")).toBe(
			join(home, "agents", "instances", "inst-123"),
		);
	});

	it("homePaths keeps a filesystem root trailing separator when PRISMALENS_HOME is root", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "Z:\\",
				PRISMALENS_INSTALL_DIR: "Y:\\prismalens-install",
			},
			"win32",
			{ packed: true, homedir: "Y:\\Users\\tester" },
		);
		expect(res.home).toBe("Z:\\");
	});

	it("refuses H as filesystem root when PRISMALENS_INSTALL_DIR is inside it with R3", () => {
		const root = parse(scratch).root;
		const install = join(root, "root-install");
		expectHomePathsError(
			() =>
				config.homePaths(
					{
						PRISMALENS_HOME: root,
						PRISMALENS_INSTALL_DIR: install,
					},
					process.platform,
					{ packed: true, homedir: join(scratch, "user") },
				),
			`The home (${root}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
		);
	});

	it("homePaths respects PRISMALENS_LOG_FILE_LOCATION over H/logs", () => {
		const base = mkdtempSync(join(scratch, "logs-override-"));
		const home = join(base, "home");
		const customLogs = join(base, "custom-logs");
		const res = config.homePaths(
			{
				PRISMALENS_HOME: home,
				PRISMALENS_INSTALL_DIR: join(base, "install"),
				PRISMALENS_LOG_FILE_LOCATION: customLogs,
			},
			process.platform,
			{ packed: true, homedir: join(base, "user") },
		);
		expect(res.logs).toBe(customLogs);
	});

	it("homePaths defaults to devHome with desktopProfile when not packed in a source checkout", () => {
		const base = mkdtempSync(join(scratch, "source-"));
		const userHome = join(base, "user");
		const checkout = join(base, "repo-copy");
		const install = join(base, "install");
		const expectedHome = config.devHome(userHome, checkout);

		const res = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: install },
			process.platform,
			{ packed: false, checkout, homedir: userHome },
		);
		expect(res.home).toBe(expectedHome);
		expect(res.desktopProfile).toBe(join(expectedHome, "desktop"));
	});

	it("homePaths defaults to ~/.prismalens with desktopProfile=null when packed and PRISMALENS_HOME is unset", () => {
		const base = mkdtempSync(join(scratch, "packed-"));
		const userHome = join(base, "user");
		const install = join(base, "install");

		const res = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: install },
			process.platform,
			{ packed: true, homedir: userHome },
		);
		expect(res.home).toBe(join(userHome, ".prismalens"));
		expect(res.desktopProfile).toBeNull();
	});

	it.skipIf(process.platform !== "win32")(
		"homePaths resolves default installDir on Windows from LOCALAPPDATA else <user>/AppData/Local (CI: proofs.yml windows-tests)",
		() => {
			const base = mkdtempSync(join(scratch, "win-install-"));
			const userHome = join(base, "user");
			const local = join(base, "local");
			const home = join(base, "home");

			const withLocal = config.homePaths(
				{ PRISMALENS_HOME: home, LOCALAPPDATA: local },
				"win32",
				{ packed: true, homedir: userHome },
			);
			expect(withLocal.installDir).toBe(join(local, "prismalens"));
			expect(withLocal.npmDir).toBe(join(local, "prismalens", "npm"));

			const withoutLocal = config.homePaths(
				{ PRISMALENS_HOME: home },
				"win32",
				{ packed: true, homedir: userHome },
			);
			expect(withoutLocal.installDir).toBe(
				join(userHome, "AppData", "Local", "prismalens"),
			);
		},
	);

	it.skipIf(process.platform === "win32")(
		"homePaths resolves default installDir on Unix from XDG_DATA_HOME else <user>/.local/share (CI: ci.yml test, proofs.yml macos-tests)",
		() => {
			const base = mkdtempSync(join(scratch, "unix-install-"));
			const userHome = join(base, "user");
			const xdg = join(base, "xdg");
			const home = join(base, "home");

			const withXdg = config.homePaths(
				{ PRISMALENS_HOME: home, XDG_DATA_HOME: xdg },
				process.platform,
				{ packed: true, homedir: userHome },
			);
			expect(withXdg.installDir).toBe(join(xdg, "prismalens"));
			expect(withXdg.npmDir).toBe(join(xdg, "prismalens", "npm"));

			const withoutXdg = config.homePaths(
				{ PRISMALENS_HOME: home },
				process.platform,
				{ packed: true, homedir: userHome },
			);
			expect(withoutXdg.installDir).toBe(
				join(userHome, ".local", "share", "prismalens"),
			);
		},
	);

	it("homePaths resolves relative PRISMALENS_INSTALL_DIR to an absolute path", () => {
		const base = mkdtempSync(join(scratch, "rel-install-"));
		const res = config.homePaths(
			{
				PRISMALENS_HOME: join(base, "home"),
				PRISMALENS_INSTALL_DIR: "rel-install-dir",
			},
			process.platform,
			{ packed: true, homedir: join(base, "user") },
		);
		expect(res.installDir).toBe(resolve("rel-install-dir"));
	});

	it("refuses PRISMALENS_WORKSPACE_DIR (R1) even when PRISMALENS_HOME is also set", () => {
		const base = mkdtempSync(join(scratch, "r1-"));
		const oldWs = join(base, "old-ws");
		expectHomePathsError(
			() =>
				config.homePaths(
					{
						PRISMALENS_WORKSPACE_DIR: oldWs,
						PRISMALENS_HOME: join(base, "new-home"),
						PRISMALENS_INSTALL_DIR: join(base, "install"),
					},
					process.platform,
					{ packed: true, homedir: join(base, "user") },
				),
			`PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${oldWs}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
		);
	});

	it("refuses a relative PRISMALENS_HOME (R2)", () => {
		const base = mkdtempSync(join(scratch, "r2-"));
		expectHomePathsError(
			() =>
				config.homePaths(
					{
						PRISMALENS_HOME: "relative/home",
						PRISMALENS_INSTALL_DIR: join(base, "install"),
					},
					process.platform,
					{ packed: true, homedir: join(base, "user") },
				),
			'PRISMALENS_HOME must be an absolute path, got "relative/home"',
		);
	});

	it.each([
		{
			name: "H equal to I",
			homeRel: "shared",
			installRel: "shared",
		},
		{
			name: "H inside I",
			homeRel: join("install", "sub"),
			installRel: "install",
		},
		{
			name: "I inside H",
			homeRel: "home",
			installRel: join("home", "install"),
		},
	])("refuses overlapping H and I ($name) with R3", ({
		homeRel,
		installRel,
	}) => {
		const base = mkdtempSync(join(scratch, "r3-"));
		const home = join(base, homeRel);
		const install = join(base, installRel);
		expectHomePathsError(
			() =>
				config.homePaths(
					{
						PRISMALENS_HOME: home,
						PRISMALENS_INSTALL_DIR: install,
					},
					process.platform,
					{ packed: true, homedir: join(base, "user") },
				),
			`The home (${home}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
		);
	});

	it("refuses when H is a symlink/junction pointing inside I (even with a non-existent tail)", () => {
		const base = mkdtempSync(join(scratch, "symlink-"));
		const install = join(base, "install");
		const target = join(install, "sub");
		const link = join(base, "link-to-install");
		mkdirSync(target, { recursive: true });
		symlinkSync(
			target,
			link,
			process.platform === "win32" ? "junction" : "dir",
		);
		const home = join(link, "missing-tail");

		expectHomePathsError(
			() =>
				config.homePaths(
					{
						PRISMALENS_HOME: home,
						PRISMALENS_INSTALL_DIR: install,
					},
					process.platform,
					{ packed: true, homedir: join(base, "user") },
				),
			`The home (${home}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
		);
	});

	it("inside compares case-insensitively on win32 and case-sensitively on linux", () => {
		expect(config.inside("C:\\Root\\Sub", "c:\\root", "win32")).toBe(true);
		expect(config.inside("C:\\Root", "c:\\root", "win32")).toBe(true);
		expect(config.inside("C:\\Root2", "c:\\root", "win32")).toBe(false);
		expect(config.inside("/Root/Sub", "/root", "linux")).toBe(false);
		expect(config.inside("/root/sub", "/root", "linux")).toBe(true);
		expect(config.inside("/root2", "/root", "linux")).toBe(false);
	});

	it.each(["VITEST", "JEST_WORKER_ID"] as const)(
		"test guard enforces R6, R8, R7 in order when %s is set, and accepts H inside PRISMALENS_TEST_ROOT",
		(marker) => {
			const base = mkdtempSync(join(scratch, `guard-${marker}-`));
			const runRoot = join(base, "run-root");
			const insideHome = join(runRoot, "home-1");
			const outsideHome = join(base, "outside-home");
			const install = join(base, "install");

			expectHomePathsError(
				() =>
					config.homePaths(
						{ [marker]: "1", PRISMALENS_INSTALL_DIR: install },
						process.platform,
						{ packed: true, homedir: join(base, "user") },
					),
				"tests must set PRISMALENS_HOME to a temporary directory",
			);

			expectHomePathsError(
				() =>
					config.homePaths(
						{
							[marker]: "1",
							PRISMALENS_HOME: outsideHome,
							PRISMALENS_INSTALL_DIR: install,
						},
						process.platform,
						{ packed: true, homedir: join(base, "user") },
					),
				"tests must run under the harness run root (PRISMALENS_TEST_ROOT unset); add vitest.home.global.mts to globalSetup and vitest.home.setup.mts to setupFiles in this project's Vitest config",
			);

			expectHomePathsError(
				() =>
					config.homePaths(
						{
							[marker]: "1",
							PRISMALENS_TEST_ROOT: runRoot,
							PRISMALENS_HOME: outsideHome,
							PRISMALENS_INSTALL_DIR: install,
						},
						process.platform,
						{ packed: true, homedir: join(base, "user") },
					),
				`tests must keep PRISMALENS_HOME inside the run root ${runRoot}, got ${outsideHome}`,
			);

			const ok = config.homePaths(
				{
					[marker]: "1",
					PRISMALENS_TEST_ROOT: runRoot,
					PRISMALENS_HOME: insideHome,
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				{ packed: true, homedir: join(base, "user") },
			);
			expect(ok.home).toBe(insideHome);
		},
	);

	it("getAppDataDir returns homePaths().home and installerDataDir returns homePaths(env, platform).installDir", () => {
		const base = mkdtempSync(join(scratch, "helpers-"));
		const install = join(base, "inst");
		const home = join(base, "home");
		expect(
			config.installerDataDir(
				{ PRISMALENS_HOME: home, PRISMALENS_INSTALL_DIR: install },
				process.platform,
			),
		).toBe(install);
		expectHomePathsError(
			() =>
				config.installerDataDir(
					{ PRISMALENS_WORKSPACE_DIR: join(base, "old") },
					process.platform,
				),
			`PRISMALENS_WORKSPACE_DIR is retired in 0.6.0 and is set to ${join(base, "old")}; unset it. 0.6.0 starts with a new home and does not open a 0.5.x workspace; pass --home or set PRISMALENS_HOME only to choose a folder other than the default`,
		);

		const prevHome = process.env.PRISMALENS_HOME;
		const prevRoot = process.env.PRISMALENS_TEST_ROOT;
		const runRoot = process.env.PRISMALENS_TEST_ROOT ?? base;
		const scopedHome = join(runRoot, "app-data-check");
		process.env.PRISMALENS_TEST_ROOT = runRoot;
		process.env.PRISMALENS_HOME = scopedHome;
		try {
			expect(config.getAppDataDir()).toBe(scopedHome);
		} finally {
			if (prevHome === undefined) delete process.env.PRISMALENS_HOME;
			else process.env.PRISMALENS_HOME = prevHome;
			if (prevRoot === undefined) delete process.env.PRISMALENS_TEST_ROOT;
			else process.env.PRISMALENS_TEST_ROOT = prevRoot;
		}
	});

	it("Vitest harness sets PRISMALENS_TEST_ROOT, PRISMALENS_HOME, PRISMALENS_INSTALL_DIR, and temp dirs under the run root (§5)", () => {
		const runRoot = process.env.PRISMALENS_TEST_ROOT ?? "";
		const home = process.env.PRISMALENS_HOME ?? "";
		const installDir = process.env.PRISMALENS_INSTALL_DIR ?? "";
		expect(runRoot).not.toBe("");
		expect(config.inside(home, runRoot, process.platform)).toBe(true);
		expect(config.inside(installDir, runRoot, process.platform)).toBe(true);
		expect(process.env.TMPDIR).toBe(join(runRoot, "tmp"));
		expect(process.env.TEMP).toBe(join(runRoot, "tmp"));
		expect(process.env.TMP).toBe(join(runRoot, "tmp"));
	});
});

describe("HOME0: homePaths review fixes (PR #1422)", () => {
	it("on linux a PRISMALENS_HOME ending in a backslash keeps it, so /x/run/victim\\ is not /x/run/victim", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "/x/run/victim\\",
				PRISMALENS_INSTALL_DIR: "/x/run/install",
			},
			"linux",
			{ packed: true, homedir: "/x/user" },
		);
		expect(res.home).toBe("/x/run/victim\\");
	});

	it("on linux a PRISMALENS_HOME ending in a slash drops it", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "/x/run/victim/",
				PRISMALENS_INSTALL_DIR: "/x/run/install",
			},
			"linux",
			{ packed: true, homedir: "/x/user" },
		);
		expect(res.home).toBe("/x/run/victim");
	});

	it("on win32 a PRISMALENS_HOME ending in a backslash or a slash drops it", () => {
		const env = { PRISMALENS_INSTALL_DIR: "Y:\\install" };
		const opts = { packed: true, homedir: "Y:\\Users\\u" };
		const back = config.homePaths(
			{ ...env, PRISMALENS_HOME: "Z:\\run\\victim\\" },
			"win32",
			opts,
		);
		const fwd = config.homePaths(
			{ ...env, PRISMALENS_HOME: "Z:\\run\\victim/" },
			"win32",
			opts,
		);
		expect(back.home).toBe("Z:\\run\\victim");
		expect(fwd.home).toBe("Z:\\run\\victim");
	});

	it("refuses a home named ..home inside the install folder with R3, since a name starting with .. is not a parent", () => {
		const r = mkdtempSync(join(scratch, "dotdot-in-"));
		const install = join(r, "install");
		const home = join(install, "..home");
		expectHomePathsError(
			() =>
				config.homePaths(
					{ PRISMALENS_INSTALL_DIR: install, PRISMALENS_HOME: home },
					process.platform,
					{ packed: true, homedir: join(r, "user") },
				),
			`The home (${home}) and the install folder (${install}) overlap; choose two separate folders with --home (or PRISMALENS_HOME) and PRISMALENS_INSTALL_DIR, neither inside the other. Nothing was changed.`,
		);
	});

	it("accepts the sibling folders <r>/a and <r>/..b as home and install", () => {
		const r = mkdtempSync(join(scratch, "dotdot-sib-"));
		const a = join(r, "a");
		const b = join(r, "..b");
		const res = config.homePaths(
			{ PRISMALENS_HOME: a, PRISMALENS_INSTALL_DIR: b },
			process.platform,
			{ packed: true, homedir: join(r, "user") },
		);
		const swapped = config.homePaths(
			{ PRISMALENS_HOME: b, PRISMALENS_INSTALL_DIR: a },
			process.platform,
			{ packed: true, homedir: join(r, "user") },
		);
		expect([res.home, res.installDir]).toEqual([a, b]);
		expect([swapped.home, swapped.installDir]).toEqual([b, a]);
	});
});

describe("homePaths().run is <home>/run", () => {
	it("follows PRISMALENS_HOME on posix", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "/data/pl-home",
				PRISMALENS_INSTALL_DIR: "/data/pl-install",
			},
			"linux",
			{ packed: true, homedir: "/home/tester" },
		);
		expect(res.run).toBe("/data/pl-home/run");
	});

	it("follows PRISMALENS_HOME on win32 with backslashes", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "Z:\\pl-home",
				PRISMALENS_INSTALL_DIR: "Y:\\pl-install",
			},
			"win32",
			{ packed: true, homedir: "Y:\\Users\\tester" },
		);
		expect(res.run).toBe("Z:\\pl-home\\run");
	});

	it("is under the packed default ~/.prismalens", () => {
		const res = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: "/data/pl-install" },
			"linux",
			{ packed: true, homedir: "/home/tester" },
		);
		expect(res.run).toBe("/home/tester/.prismalens/run");
	});

	it("is under the dev home of a source checkout", () => {
		const res = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: "/data/pl-install" },
			"linux",
			{ packed: false, checkout: "/src/repo-copy", homedir: "/home/tester" },
		);
		expect(res.home).toMatch(
			/^\/home\/tester\/\.prismalens-dev\/repo-copy-[0-9a-f]+$/,
		);
		expect(res.run).toBe(`${res.home}/run`);
	});
});

describe("homePaths().agentBin is <home>/agents/bin/<component>[/<version>]", () => {
	it("follows PRISMALENS_HOME on posix with and without version", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "/data/pl-home",
				PRISMALENS_INSTALL_DIR: "/data/pl-install",
			},
			"linux",
			{ packed: true, homedir: "/home/tester" },
		);
		expect(res.agentBin("claude-code")).toBe(
			"/data/pl-home/agents/bin/claude-code",
		);
		expect(res.agentBin("claude-code", "2.1.346")).toBe(
			"/data/pl-home/agents/bin/claude-code/2.1.346",
		);
	});

	it("follows PRISMALENS_HOME on win32 with backslashes and optional version", () => {
		const res = config.homePaths(
			{
				PRISMALENS_HOME: "Z:\\pl-home",
				PRISMALENS_INSTALL_DIR: "Y:\\pl-install",
			},
			"win32",
			{ packed: true, homedir: "Y:\\Users\\tester" },
		);
		expect(res.agentBin("claude-code")).toBe(
			"Z:\\pl-home\\agents\\bin\\claude-code",
		);
		expect(res.agentBin("claude-code", "2.1.346")).toBe(
			"Z:\\pl-home\\agents\\bin\\claude-code\\2.1.346",
		);
	});

	it("is under the packed default ~/.prismalens and dev home", () => {
		const packed = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: "/data/pl-install" },
			"linux",
			{ packed: true, homedir: "/home/tester" },
		);
		expect(packed.agentBin("codex", "0.172.0")).toBe(
			"/home/tester/.prismalens/agents/bin/codex/0.172.0",
		);

		const dev = config.homePaths(
			{ PRISMALENS_INSTALL_DIR: "/data/pl-install" },
			"linux",
			{ packed: false, checkout: "/src/repo-copy", homedir: "/home/tester" },
		);
		expect(dev.agentBin("codex")).toBe(`${dev.home}/agents/bin/codex`);
	});
});

describe("homePaths on a home an installed app made", () => {
	const user = join(scratch, "installed-user");
	const madeBy = (home: string, createdBy: string) => {
		mkdirSync(home, { recursive: true });
		writeFileSync(
			join(home, "home.json"),
			JSON.stringify({
				format: 1,
				instanceId: "01234567-89ab-4cde-8fab-0123456789ab",
				port: 6473,
				createdBy,
				createdAt: "2026-01-01T00:00:00.000Z",
			}),
		);
		return home;
	};
	const resolveFrom = (
		home: string,
		checkout: string | null,
		env: NodeJS.ProcessEnv = {},
		runsFrom?: string,
	) =>
		config.homePaths(
			{
				PRISMALENS_HOME: home,
				PRISMALENS_INSTALL_DIR: join(scratch, "installed-root"),
				...env,
			},
			process.platform,
			{ homedir: user, checkout, runsFrom },
		).home;

	it("refuses it from a source checkout as an installed home", () => {
		const home = madeBy(join(scratch, "released"), "0.6.2");
		let caught: unknown;
		try {
			resolveFrom(home, REPO_ROOT);
		} catch (error) {
			caught = error;
		}
		expect(caught).toMatchObject({
			name: "HomeRefusedError",
			kind: "installed",
			home,
			message: config.installedHomeMessage(home, "0.6.2"),
		});
	});

	it("opens it from an installed build", () => {
		const home = madeBy(join(scratch, "released-packed"), "0.6.2");
		expect(resolveFrom(home, null)).toBe(home);
	});

	it("opens it from an app packaged inside a source checkout", () => {
		const home = madeBy(join(scratch, "released-in-release"), "0.6.2");
		const packaged = join(
			REPO_ROOT,
			"apps/desktop/release/win-unpacked/resources/prismalens.asar/prismalens/dist/src/host/config/utils",
		);
		expect(resolveFrom(home, REPO_ROOT, {}, packaged)).toBe(home);
	});

	it("opens it from a source checkout when PRISMALENS_OPEN_INSTALLED_HOME is its path", () => {
		const home = madeBy(join(scratch, "released-on-purpose"), "0.6.2");
		const env = { PRISMALENS_OPEN_INSTALLED_HOME: home };
		expect(resolveFrom(home, REPO_ROOT, env)).toBe(home);
	});

	it("opens it from a source checkout inside the harness run root", () => {
		const home = madeBy(join(scratch, "released-in-tests"), "0.6.2");
		const env = { PRISMALENS_TEST_ROOT: scratch };
		expect(resolveFrom(home, REPO_ROOT, env)).toBe(home);
	});

	it.each([
		["a marked source run", "0.6.2+source"],
		["the API before source runs were marked", "0.0.1"],
		["db:init before source runs were marked", "unknown"],
	])("opens a home made by %s", (_maker, createdBy) => {
		const home = madeBy(join(scratch, `source-${createdBy}`), createdBy);
		expect(resolveFrom(home, REPO_ROOT)).toBe(home);
	});

	it("opens a dev home whose marker carries a release version", () => {
		const home = madeBy(config.devHome(user, REPO_ROOT), "0.6.2");
		expect(resolveFrom(home, REPO_ROOT)).toBe(home);
	});
});
