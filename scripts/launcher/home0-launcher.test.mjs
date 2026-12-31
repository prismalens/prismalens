// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { installLauncher, lastJson, release, workdir } from "./fixtures.mjs";
import * as launcher from "./launcher.mjs";

const MESSAGES = JSON.parse(
	readFileSync(new URL("../install/home-roots.json", import.meta.url), "utf8"),
).messages;
const retiredMessage = (value) =>
	MESSAGES.retired.replace("{value}", () => value);
const overlapMessage = (home, install) =>
	MESSAGES.overlap
		.replace("{home}", () => home)
		.replace("{install}", () => install);

function runLauncher(bin, args, extraEnv = {}, cwd = workdir()) {
	const ambient = workdir("pl-ambient-");
	const env = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (v === undefined) continue;
		if (
			k === "PRISMALENS_WORKSPACE_DIR" ||
			k === "PRISMALENS_LAUNCHER_DIR" ||
			k === "PRISMALENS_HOME" ||
			k === "PRISMALENS_INSTALL_DIR"
		) {
			continue;
		}
		env[k] = v;
	}
	env.HOME = join(ambient, "home");
	env.USERPROFILE = join(ambient, "home");
	env.APPDATA = join(ambient, "appdata");
	env.LOCALAPPDATA = join(ambient, "localappdata");
	env.XDG_DATA_HOME = join(ambient, "xdg-data");
	env.XDG_CONFIG_HOME = join(ambient, "xdg-config");
	env.XDG_STATE_HOME = join(ambient, "xdg-state");
	env.XDG_CACHE_HOME = join(ambient, "xdg-cache");
	env.PRISMALENS_RELEASE_BASE_URL = "";
	for (const [k, v] of Object.entries(extraEnv)) {
		if (v === undefined) delete env[k];
		else env[k] = v;
	}
	return new Promise((done) => {
		const child = spawn(process.execPath, [bin, ...args], {
			cwd,
			env,
			windowsHide: true,
		});
		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (d) => {
			stdout += d;
		});
		child.stderr?.on("data", (d) => {
			stderr += d;
		});
		child.on("close", (status) => done({ status, stdout, stderr }));
	});
}

test("launcherRoots resolves packed home (--home > PRISMALENS_HOME > ~/.prismalens), installDir, and npmDir", () => {
	const dir = workdir();
	const user = join(dir, "user");
	const cwd = join(dir, "cwd");
	const install = join(dir, "install");
	const prevCwd = process.cwd();
	mkdirSync(cwd, { recursive: true });
	process.chdir(cwd);
	try {
		const byFlag = launcher.launcherRoots(
			{
				PRISMALENS_HOME: join(dir, "env-home"),
				PRISMALENS_INSTALL_DIR: install,
			},
			process.platform,
			{ home: "rel-flag", homedir: user },
		);
		assert.deepEqual(byFlag, {
			home: resolve(cwd, "rel-flag"),
			installDir: install,
			npmDir: join(install, "npm"),
		});

		const byEnv = launcher.launcherRoots(
			{
				PRISMALENS_HOME: join(dir, "env-home"),
				PRISMALENS_INSTALL_DIR: install,
			},
			process.platform,
			{ homedir: user },
		);
		assert.deepEqual(byEnv, {
			home: join(dir, "env-home"),
			installDir: install,
			npmDir: join(install, "npm"),
		});

		const byDefault = launcher.launcherRoots(
			{ PRISMALENS_INSTALL_DIR: install },
			process.platform,
			{ homedir: user },
		);
		assert.deepEqual(byDefault, {
			home: join(user, ".prismalens"),
			installDir: install,
			npmDir: join(install, "npm"),
		});
	} finally {
		process.chdir(prevCwd);
	}
});

test("cacheRoot returns PRISMALENS_INSTALL_DIR/npm", () => {
	const dir = workdir();
	const install = join(dir, "inst");
	const home = join(dir, "home");
	assert.equal(
		launcher.cacheRoot(
			{ PRISMALENS_INSTALL_DIR: install, PRISMALENS_HOME: home },
			process.platform,
		),
		join(install, "npm"),
	);
});

test("launcherRoots refuses R1, R5, R2, and R3 with exact messages", () => {
	const dir = workdir();
	const user = join(dir, "user");
	const oldWs = join(dir, "old-ws");
	const install = join(dir, "inst$&");

	assert.throws(
		() =>
			launcher.launcherRoots(
				{
					PRISMALENS_WORKSPACE_DIR: oldWs,
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				{ homedir: user },
			),
		{
			message: retiredMessage(oldWs),
		},
	);

	assert.throws(
		() =>
			launcher.launcherRoots(
				{
					PRISMALENS_LAUNCHER_DIR: join(dir, "old-cache"),
					PRISMALENS_HOME: join(dir, "home"),
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				{ homedir: user },
			),
		{
			message:
				"PRISMALENS_LAUNCHER_DIR was removed in 0.6.0; set PRISMALENS_INSTALL_DIR to a folder and runtimes go in its npm folder",
		},
	);

	assert.throws(
		() =>
			launcher.launcherRoots(
				{
					PRISMALENS_HOME: "rel/home",
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				{ homedir: user },
			),
		{
			message: 'PRISMALENS_HOME must be an absolute path, got "rel/home"',
		},
	);

	assert.throws(
		() =>
			launcher.launcherRoots(
				{
					PRISMALENS_HOME: install,
					PRISMALENS_INSTALL_DIR: install,
				},
				process.platform,
				{ homedir: user },
			),
		{
			message: overlapMessage(install, install),
		},
	);
});

test("launcherRoots refuses a home named ..home inside the install folder with R3, and accepts siblings a and ..b", () => {
	const dir = workdir();
	const user = join(dir, "user");
	const install = join(dir, "install");
	const home = join(install, "..home");

	assert.throws(
		() =>
			launcher.launcherRoots(
				{ PRISMALENS_HOME: home, PRISMALENS_INSTALL_DIR: install },
				process.platform,
				{ homedir: user },
			),
		{
			message: overlapMessage(home, install),
		},
	);

	const a = join(dir, "a");
	const b = join(dir, "..b");
	assert.deepEqual(
		launcher.launcherRoots(
			{ PRISMALENS_HOME: a, PRISMALENS_INSTALL_DIR: b },
			process.platform,
			{ homedir: user },
		),
		{ home: a, installDir: b, npmDir: join(b, "npm") },
	);
});

test("main() refuses --workspace (R4) with exit 1 before creating cache or downloading", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const r = await runLauncher(bin, ["--workspace", join(dir, "ws")], {
		PRISMALENS_HOME: join(dir, "home"),
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		"prismalens: --workspace was replaced by --home in 0.6.0; pass --home <same folder>",
	);
	assert.equal(existsSync(install), false);
});

test("main() refuses --workspace= (R4) with exit 1 before creating cache", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const r = await runLauncher(bin, [`--workspace=${join(dir, "ws")}`], {
		PRISMALENS_HOME: join(dir, "home"),
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		"prismalens: --workspace was replaced by --home in 0.6.0; pass --home <same folder>",
	);
	assert.equal(existsSync(install), false);
});

test("main() refuses PRISMALENS_WORKSPACE_DIR (R1) with exit 1 before creating cache", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const oldWs = join(dir, "old-ws");
	const r = await runLauncher(bin, ["--exit", "0"], {
		PRISMALENS_WORKSPACE_DIR: oldWs,
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(r.stderr.trim(), `prismalens: ${retiredMessage(oldWs)}`);
	assert.equal(existsSync(install), false);
});

test("main() refuses PRISMALENS_LAUNCHER_DIR (R5) with exit 1 before creating cache", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const r = await runLauncher(bin, ["--exit", "0"], {
		PRISMALENS_LAUNCHER_DIR: join(dir, "old-cache"),
		PRISMALENS_HOME: join(dir, "home"),
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		"prismalens: PRISMALENS_LAUNCHER_DIR was removed in 0.6.0; set PRISMALENS_INSTALL_DIR to a folder and runtimes go in its npm folder",
	);
	assert.equal(existsSync(install), false);
});

test("main() refuses relative PRISMALENS_HOME (R2) with exit 1 before creating cache", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const r = await runLauncher(bin, ["--exit", "0"], {
		PRISMALENS_HOME: "rel-home",
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		'prismalens: PRISMALENS_HOME must be an absolute path, got "rel-home"',
	);
	assert.equal(existsSync(install), false);
});

test("main() refuses overlapping PRISMALENS_HOME and PRISMALENS_INSTALL_DIR (R3) with exit 1", async () => {
	const dir = workdir();
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const install = join(dir, "install");
	const emptyMirror = pathToFileURL(join(dir, "empty-mirror")).href;
	const r = await runLauncher(bin, ["--exit", "0"], {
		PRISMALENS_HOME: install,
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: emptyMirror,
	});
	assert.equal(r.status, 1, r.stderr);
	assert.equal(
		r.stderr.trim(),
		`prismalens: ${overlapMessage(install, install)}`,
	);
});

test("main() caches runtimes inside PRISMALENS_INSTALL_DIR/npm", async () => {
	const dir = workdir();
	const mirror = join(dir, "mirror");
	const install = join(dir, "install");
	const home = join(dir, "home");
	release(mirror, "0.6.0");
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");

	const r = await runLauncher(bin, ["hello", "--exit", "0"], {
		PRISMALENS_HOME: home,
		PRISMALENS_INSTALL_DIR: install,
		PRISMALENS_RELEASE_BASE_URL: pathToFileURL(mirror).href,
	});
	assert.equal(r.status, 0, r.stderr);
	const seen = lastJson(r.stdout);
	assert.equal(seen.version, "0.6.0");
	const host = `${process.platform}-${process.arch}`;
	assert.equal(existsSync(join(install, "npm", `active-${host}.json`)), true);
});

test("pl --launcher-switch stable --home <h> checks <h>/data/prismalens.db for migration skew (§4, §9.3)", async () => {
	const dir = workdir();
	const mirror = join(dir, "mirror");
	const install = join(dir, "install");
	const envHome = join(dir, "env-home");
	const flagHome = join(dir, "flag-home");
	mkdirSync(envHome, { recursive: true });
	mkdirSync(join(flagHome, "data"), { recursive: true });
	release(mirror, "0.6.0");
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");

	writeFileSync(
		join(flagHome, "home.json"),
		JSON.stringify({
			format: 1,
			instanceId: "11111111-1111-4111-8111-111111111111",
			port: 6473,
			createdBy: "test",
			createdAt: "2026-01-01T00:00:00Z",
		}),
	);
	const db = new DatabaseSync(join(flagHome, "data", "prismalens.db"));
	db.exec(
		'CREATE TABLE "_prisma_migrations" ("id" TEXT PRIMARY KEY, "checksum" TEXT, "finished_at" DATETIME, "migration_name" TEXT, "logs" TEXT, "rolled_back_at" DATETIME, "started_at" DATETIME, "applied_steps_count" INTEGER)',
	);
	db.prepare(
		'INSERT INTO "_prisma_migrations" VALUES (?, ?, CURRENT_TIMESTAMP, ?, NULL, NULL, CURRENT_TIMESTAMP, 1)',
	).run("1", "x", "20261117000000_threads");
	db.close();

	const r = await runLauncher(
		bin,
		["--launcher-switch", "stable", "--home", flagHome],
		{
			PRISMALENS_HOME: envHome,
			PRISMALENS_INSTALL_DIR: install,
			PRISMALENS_RELEASE_BASE_URL: pathToFileURL(mirror).href,
		},
	);
	assert.equal(r.status, 1, r.stderr);
	assert.match(
		r.stderr,
		/records a migration PrismaLens 0\.6\.0 does not ship \(20261117000000_threads\)/,
	);
	assert.ok(
		r.stderr.includes(join(flagHome, "data", "prismalens.db")),
		r.stderr,
	);
	const host = `${process.platform}-${process.arch}`;
	assert.equal(existsSync(join(install, "npm", `active-${host}.json`)), false);
	rmSync(dir, { recursive: true, force: true });
});

test("homeRefusal matches the shared messages for fresh, staged, marked, newer, legacy, foreign and file homes", () => {
	const dir = workdir();
	const fresh = join(dir, "fresh");
	const staged = join(dir, "staged");
	const current = join(dir, "current");
	const newer = join(dir, "newer");
	const legacy = join(dir, "legacy");
	const foreign = join(dir, "foreign");
	const file = join(dir, "file");
	for (const home of [staged, current, newer, legacy, foreign]) mkdirSync(home);
	writeFileSync(join(staged, "home.json.123.tmp"), "staging");
	writeFileSync(
		join(current, "home.json"),
		JSON.stringify({
			format: 1,
			instanceId: "11111111-1111-4111-8111-111111111111",
			port: 6473,
			createdBy: "test",
			createdAt: "2026-01-01T00:00:00Z",
		}),
	);
	writeFileSync(join(newer, "home.json"), JSON.stringify({ format: 2 }));
	writeFileSync(join(legacy, "prismalens.db"), "legacy");
	writeFileSync(join(foreign, "other"), "foreign");
	writeFileSync(file, "file");
	assert.equal(launcher.homeRefusal(fresh), null);
	assert.equal(launcher.homeRefusal(staged), null);
	assert.equal(launcher.homeRefusal(current), null);
	assert.equal(
		launcher.homeRefusal(newer),
		MESSAGES.newer.replaceAll("{home}", newer).replace("{value}", "2"),
	);
	assert.equal(
		launcher.homeRefusal(legacy),
		MESSAGES.legacy.replaceAll("{home}", legacy),
	);
	assert.equal(
		launcher.homeRefusal(foreign),
		MESSAGES.foreign.replaceAll("{home}", foreign),
	);
	assert.equal(
		launcher.homeRefusal(file),
		MESSAGES.file.replaceAll("{home}", file),
	);
});

test("launcher switch refuses a legacy home before claiming a runtime", async () => {
	const dir = workdir();
	const home = join(dir, "legacy");
	const install = join(dir, "install");
	mkdirSync(home);
	writeFileSync(join(home, "prismalens.db"), "old bytes");
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const r = await runLauncher(
		bin,
		["--launcher-switch", "stable", "--home", home],
		{ PRISMALENS_INSTALL_DIR: install },
	);
	assert.equal(r.status, 1);
	assert.equal(
		r.stderr.trim(),
		`prismalens: ${MESSAGES.legacy.replaceAll("{home}", home)}`,
	);
	assert.equal(readFileSync(join(home, "prismalens.db"), "utf8"), "old bytes");
	assert.equal(
		existsSync(
			join(install, "npm", `active-${process.platform}-${process.arch}.json`),
		),
		false,
	);
});

for (const [name, contents, reason] of [
	[
		"empty",
		"{}",
		'must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}',
	],
	[
		"null",
		"null",
		'must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}',
	],
	[
		"partial",
		'{"format":1}',
		'must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}',
	],
	["invalid", "{", "is not JSON"],
]) {
	test(`homeRefusal rejects ${name} marker with the exact message`, () => {
		const home = join(workdir(), name);
		mkdirSync(home);
		writeFileSync(join(home, "home.json"), contents);
		assert.equal(
			launcher.homeRefusal(home),
			`${join(home, "home.json")} ${reason}; set PRISMALENS_HOME to another folder, or restore the file. Nothing was changed.`,
		);
	});
}

test("launcher switch refuses a damaged marker without changing the active pointer", async () => {
	const dir = workdir();
	const home = join(dir, "home");
	const install = join(dir, "install");
	const pointer = join(
		install,
		"npm",
		`active-${process.platform}-${process.arch}.json`,
	);
	const mirror = join(dir, "mirror");
	release(mirror, "0.6.0");
	mkdirSync(home);
	mkdirSync(join(install, "npm"), { recursive: true });
	writeFileSync(join(home, "home.json"), "{}");
	writeFileSync(pointer, "existing pointer");
	const bin = installLauncher(join(dir, "pkg"), "0.6.0");
	const r = await runLauncher(
		bin,
		["--launcher-switch", "stable", "--home", home],
		{
			PRISMALENS_INSTALL_DIR: install,
			PRISMALENS_RELEASE_BASE_URL: pathToFileURL(mirror).href,
		},
	);
	assert.equal(r.status, 1);
	assert.equal(
		r.stderr.trim(),
		`prismalens: ${join(home, "home.json")} must hold {"format": 1, "instanceId": "<uuid>", "port": <1-65535>, "createdBy", "createdAt"}; set PRISMALENS_HOME to another folder, or restore the file. Nothing was changed.`,
	);
	assert.equal(readFileSync(pointer, "utf8"), "existing pointer");
});
