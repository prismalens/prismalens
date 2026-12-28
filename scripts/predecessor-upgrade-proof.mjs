#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The published 0.5.11 meets this build, through its own commands. 0.6.0 opens no 0.5 home, so
 * what is proven is that the home stays as it was and the person is told why.
 *
 *   node scripts/predecessor-upgrade-proof.mjs <dir-with-app-tarball> <flow>...
 *
 *   npm          npm's 0.5.11: its `pl upgrade` puts itself back; the install by hand is refused.
 *   self-update  (Linux) the installer's 0.5.11: its `pl upgrade` succeeds without a service.
 *   service      (Linux, a throwaway CI account) 0.5.11 judges the trial and rolls it back.
 *   custom       a 0.6 home in PRISMALENS_HOME, updated by the steps in the activation design,
 *                beside a 0.5 home in the default place. Needs `pnpm build` in this checkout.
 */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { spawnSync } from "cross-spawn";
import { resolveWindowsPowerShell } from "../apps/runtime/src/host/config/utils/windows-powershell.ts";
import {
	inventory,
	makeRealLegacyHome,
} from "./install/legacy-home-from-release.mjs";
import { baseEnv, homeDirs, killTree } from "./lib/gate-portable.mjs";
import {
	launcherCommand,
	mirrorPublished,
	prepareLauncher,
} from "./lib/launcher-mirror.mjs";
import { startLocalRegistry } from "./lib/local-registry.mjs";

const WIN = process.platform === "win32";
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OLD = "0.5.11";
const NEW = "0.6.0";
const REFUSAL = `holds a PrismaLens 0.5 workspace, which ${NEW} doesn't open. Nothing was changed.`;
const work = realpathSync(mkdtempSync(join(tmpdir(), "pl-predecessor-")));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (m) => console.log(`[predecessor] OK   ${m}`);
const tail = (s) => s.slice(-1500);

function check(condition, message) {
	if (!condition) throw new Error(message);
}
function equal(actual, expected, what) {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	check(a === e, `${what}: expected ${e}, got ${a}`);
}
function says(out, text) {
	check(out.includes(text), `no "${text}" in:\n${tail(out)}`);
}

// PowerShell 7's module path breaks the Windows PowerShell the installer runs in (#965).
const cleanEnv = Object.fromEntries(
	Object.entries(process.env).filter(
		([k]) => !/^(npm_|PRISMALENS_|PSModulePath$)/i.test(k),
	),
);
const QUIET = {
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
	PRISMALENS_DESKTOP: "0",
	PRISMALENS_NO_MODIFY_PATH: "1",
};

/** A made-up person: their own home folder, temp folder and environment. */
function person(name) {
	const dir = join(work, name);
	const home = join(dir, "home");
	const env = {
		...cleanEnv,
		...baseEnv({ home, tmp: join(dir, "tmp") }),
		...QUIET,
	};
	for (const d of homeDirs(env)) mkdirSync(d, { recursive: true });
	return { dir, home, env, defaultHome: join(home, ".prismalens") };
}

function sh(command, args, env, options = {}) {
	const r = spawnSync(command, args, {
		env,
		encoding: "utf8",
		timeout: 900_000,
		...options,
	});
	if (r.error) throw r.error;
	return {
		code: r.status,
		out: stripVTControlCharacters(`${r.stdout ?? ""}${r.stderr ?? ""}`),
	};
}
function must(command, args, env, options) {
	const r = sh(command, args, env, options);
	check(
		r.code === 0,
		`${command} ${args.join(" ")} exited ${r.code}: ${tail(r.out)}`,
	);
	return r.out;
}

/** `pl` as npm installs it under `prefix`, with no shim between. */
function npmPl(prefix) {
	const dir = join(
		prefix,
		...(WIN ? [] : ["lib"]),
		"node_modules",
		"prismalens",
	);
	return (args) => {
		const { bin } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
		return {
			command: process.execPath,
			args: [join(dir, bin.pl), ...args],
			shell: false,
		};
	};
}
const wrapperPl = (binDir) => (args) =>
	launcherCommand(join(binDir, WIN ? "pl.cmd" : "pl"), args);

const run = (pl, args, env) => {
	const c = pl(args);
	return sh(c.command, c.args, env, { shell: c.shell });
};
const version = (pl, env) => {
	const r = run(pl, ["--version"], env);
	check(r.code === 0, `pl --version exited ${r.code}: ${tail(r.out)}`);
	return r.out.trim().split(/\r?\n/).at(-1);
};

/** `pl up` until it answers /health or exits; a running one is stopped with its tree. */
async function up(pl, env, port) {
	const c = pl(["up", "--port", String(port), "--no-open"]);
	const child = spawn(c.command, c.args, {
		env,
		shell: c.shell,
		detached: !WIN,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let log = "";
	for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (log += d));
	const closed = new Promise((r) => child.on("close", r));
	const out = () => stripVTControlCharacters(log);
	const get = (path) =>
		fetch(`http://127.0.0.1:${port}${path}`, {
			signal: AbortSignal.timeout(2_000),
		}).catch(() => null);
	const stop = async () => {
		if (child.exitCode !== null) return;
		killTree(child.pid, "SIGINT");
		await Promise.race([closed, sleep(30_000)]);
		killTree(child.pid, "SIGKILL");
		await Promise.race([closed, sleep(5_000)]);
	};
	for (let i = 0; i < 900; i++) {
		if (child.exitCode !== null) {
			await Promise.race([closed, sleep(5_000)]);
			return { code: child.exitCode, out: out(), stop };
		}
		if ((await get("/health"))?.ok) {
			const instance = async () => (await get("/api/instance"))?.json();
			return { code: null, out: out(), instance, stop };
		}
		await sleep(1_000);
	}
	await stop();
	throw new Error(`pl up neither answered nor exited: ${tail(out())}`);
}

async function boots(pl, env, port, what) {
	const server = await up(pl, env, port);
	check(
		server.code === null,
		`${what}: pl up exited ${server.code}: ${tail(server.out)}`,
	);
	await server.stop();
}

/** The new version refuses `p`'s 0.5 home, says why, and leaves every byte of it. */
async function refused(pl, p, env, port) {
	const before = inventory(p.defaultHome);
	const server = await up(pl, env, port);
	await server.stop();
	check(
		server.code !== null && server.code !== 0,
		`pl up did not refuse the 0.5 home: ${tail(server.out)}`,
	);
	says(server.out, REFUSAL);
	equal(inventory(p.defaultHome), before, "the 0.5 home after the refusal");
}

// ---------------------------------------------------------------------------
// The made-up 0.5 home
// ---------------------------------------------------------------------------

const ROWS = {
	settings: { id: "made-up-setting", key: "made-up.theme", value: '"dark"' },
	repositories: {
		id: "made-up-project",
		fullName: "made-up/shop",
		url: "https://example.invalid/shop",
	},
	// 0.5 keeps its threads in this table.
	investigations: {
		id: "made-up-thread",
		title: "Fix the basket",
		status: "completed",
	},
};

let legacy;
/** A copy of a home the published 0.5.11 wrote, with a thread, a project and a setting added. */
async function legacyHome(to) {
	if (!legacy) {
		legacy = join(work, "legacy");
		mkdirSync(legacy);
		await makeRealLegacyHome(legacy, { version: OLD });
		const db = new DatabaseSync(join(legacy, "prismalens.db"));
		for (const [table, set] of Object.entries(ROWS)) {
			const columns = db.prepare(`PRAGMA table_info("${table}")`).all();
			const row = { ...set };
			for (const c of columns) {
				if (c.name in row || !c.notnull || c.dflt_value !== null) continue;
				row[c.name] = /DATE|TIME/i.test(c.type)
					? new Date().toISOString()
					: /INT|REAL|NUM|BOOL/i.test(c.type)
						? 0
						: "x";
			}
			const names = Object.keys(row);
			db.prepare(
				`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(",")}) VALUES (${names.map(() => "?").join(",")})`,
			).run(...Object.values(row));
		}
		db.close();
		rmSync(join(legacy, "prismalens.lock"), { force: true });
	}
	cpSync(legacy, to, { recursive: true });
}

/** Reads a copy of the database, since opening one changes its files. */
function legacyRows(home) {
	const copy = mkdtempSync(join(work, "read-"));
	for (const f of readdirSync(home))
		if (f.startsWith("prismalens.db"))
			copyFileSync(join(home, f), join(copy, f));
	const db = new DatabaseSync(join(copy, "prismalens.db"));
	try {
		return Object.fromEntries(
			Object.entries(ROWS).map(([table, set]) => [
				table,
				db
					.prepare(
						`SELECT ${Object.keys(set).join(",")} FROM "${table}" WHERE id = ?`,
					)
					.all(set.id)
					.map((r) => ({ ...r })),
			]),
		);
	} finally {
		db.close();
	}
}
const SEEDED = Object.fromEntries(
	Object.entries(ROWS).map(([table, set]) => [table, [set]]),
);

// ---------------------------------------------------------------------------
// The release mirror: the published 0.5.11 archive and this build as 0.6.0
// ---------------------------------------------------------------------------

const published = (spec, field) =>
	JSON.parse(
		must("npm", ["view", spec, field, "--json"], cleanEnv, {
			stdio: ["ignore", "pipe", "inherit"],
		}),
	);

async function releases(tarballDir) {
	const tgz = readdirSync(tarballDir).find((f) =>
		/^prismalens-\d.*\.tgz$/.test(f),
	);
	check(tgz, `no prismalens-*.tgz in ${tarballDir}`);
	const mirror = prepareLauncher({
		tgz: join(tarballDir, tgz),
		work: join(work, "release"),
		releases: [{ version: NEW, launcher: true }],
	});
	const { sha256 } = published(`prismalens@${OLD}`, "prismalens.release");
	await mirrorPublished(mirror.root, { version: OLD, sha256 });
	return mirror;
}

/** The installer's copy of the published 0.5.11, installed by the live script. */
function installOld(env) {
	if (WIN)
		must(
			resolveWindowsPowerShell(),
			[
				"-NoProfile",
				"-ExecutionPolicy",
				"Bypass",
				"-Command",
				`& ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Version ${OLD} -NoDesktop -NoModifyPath`,
			],
			env,
		);
	else
		must(
			"sh",
			[
				"-c",
				`curl -fsSL https://prismalens.io/install.sh | sh -s -- --version ${OLD} --no-desktop --no-modify-path`,
			],
			env,
		);
}

/**
 * The old `pl upgrade` pipes prismalens.io/install.sh into sh. On release day that serves this
 * checkout's script, so this curl does.
 */
function releaseDayPath(dir, path) {
	const shim = join(dir, "shim");
	mkdirSync(shim, { recursive: true });
	const curl = join(shim, "curl");
	writeFileSync(
		curl,
		`#!/bin/sh\nfor a in "$@"; do\n\t[ "$a" != https://prismalens.io/install.sh ] || exec cat '${join(ROOT, "scripts/install/install.sh")}'\ndone\nexec /usr/bin/curl "$@"\n`,
	);
	chmodSync(curl, 0o755);
	return `${shim}:${path}`;
}

// ---------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------

async function npmFlow(mirror, registry) {
	const p = person("npm");
	const prefix = join(p.dir, "prefix");
	const env = {
		...p.env,
		NPM_CONFIG_USERCONFIG: registry.npmrc,
		NPM_CONFIG_REGISTRY: registry.registry,
		NPM_CONFIG_PREFIX: prefix,
		PRISMALENS_RELEASE_BASE_URL: mirror.baseUrl,
	};
	const pl = npmPl(prefix);
	const install = (v) =>
		must(
			"npm",
			["install", "-g", `prismalens@${v}`, "--no-audit", "--no-fund"],
			env,
		);
	await legacyHome(p.defaultHome);
	install(OLD);
	equal(version(pl, env), OLD, "the installed predecessor");
	await boots(pl, env, 3201, OLD);
	equal(legacyRows(p.defaultHome), SEEDED, `rows ${OLD} serves`);

	const upgraded = run(pl, ["upgrade", "--version", NEW], env);
	equal(upgraded.code, 1, `${OLD}'s pl upgrade exit code`);
	says(upgraded.out, "--workspace was replaced by --home in 0.6.0");
	says(upgraded.out, `${OLD} is still the version that runs.`);
	says(upgraded.out, `npm's launcher is back on ${OLD}.`);
	equal(version(pl, env), OLD, "the version after the failed upgrade");
	equal(legacyRows(p.defaultHome), SEEDED, "rows after the failed upgrade");
	await boots(pl, env, 3201, `${OLD} after the failed upgrade`);
	ok(`npm: ${OLD}'s pl upgrade stops, puts ${OLD} back, and it serves`);

	install(NEW);
	equal(version(pl, env), NEW, "the version installed by hand");
	await refused(pl, p, env, 3201);
	ok(`npm: ${NEW} refuses the 0.5 home, says why, changes no byte`);

	const reset = run(pl, ["reset", "--set-aside"], env);
	equal(reset.code, 0, `pl reset --set-aside: ${tail(reset.out)}`);
	check(!existsSync(p.defaultHome), "pl reset --set-aside left the home");
	const aside = readdirSync(p.home).filter((n) =>
		/^\.prismalens-0\.5-\d{8}$/.test(n),
	);
	equal(aside.length, 1, "homes set aside");
	install(OLD);
	cpSync(join(p.home, aside[0]), p.defaultHome, { recursive: true });
	const stale = run(pl, ["--version"], env);
	const old = await up(pl, env, 3201);
	await old.stop();
	check(
		old.code !== null && old.code !== 0,
		`${OLD} started over a ${NEW} launcher pointer (--version: ${stale.out})`,
	);
	says(old.out, `is older than the stable ${NEW} this copy runs`);
	const back = { ...env, PRISMALENS_ALLOW_DOWNGRADE: "1" };
	await boots(pl, back, 3201, `${OLD} again`);
	equal(legacyRows(p.defaultHome), SEEDED, "rows after going back");
	ok(
		`npm: back on ${OLD} with the folder renamed back, which needs PRISMALENS_ALLOW_DOWNGRADE=1`,
	);
}

async function selfUpdateFlow(mirror) {
	const p = person("self-update");
	await legacyHome(p.defaultHome);
	installOld(p.env);
	const pl = wrapperPl(join(p.home, ".local", "bin"));
	const env = {
		...p.env,
		PRISMALENS_RELEASE_BASE_URL: mirror.baseUrl,
		PATH: releaseDayPath(p.dir, p.env.PATH),
	};
	equal(version(pl, env), OLD, "the installed predecessor");
	const upgraded = run(pl, ["upgrade", "--version", NEW], env);
	equal(
		upgraded.code,
		0,
		`${OLD}'s pl upgrade exit code: ${tail(upgraded.out)}`,
	);
	says(upgraded.out, `Upgraded to ${NEW}. Start it with pl up.`);
	equal(version(pl, env), NEW, "the version after the upgrade");
	equal(legacyRows(p.defaultHome), SEEDED, "rows after the upgrade");
	await refused(pl, p, env, 3202);
	ok(
		`self-update: ${OLD}'s pl upgrade reaches ${NEW}, which refuses the 0.5 home and says why`,
	);
}

/** 0.5.11 as a systemd service judges the trial: the one path with an outside judge. */
async function serviceFlow(mirror) {
	check(
		process.env.CI && !WIN,
		"the service flow needs a throwaway CI account",
	);
	const home = join(homedir(), ".prismalens");
	const bin = join(homedir(), ".local", "bin");
	check(!existsSync(home), `${home} exists; not a throwaway account`);
	const env = {
		...cleanEnv,
		...QUIET,
		PRISMALENS_RELEASE_BASE_URL: mirror.baseUrl,
		PATH: releaseDayPath(join(work, "service"), cleanEnv.PATH),
	};
	await legacyHome(home);
	installOld(env);
	const pl = wrapperPl(bin);
	const health = async () => {
		for (let i = 0; i < 180; i++) {
			const res = await fetch("http://127.0.0.1:3203/api/instance", {
				signal: AbortSignal.timeout(2_000),
			}).catch(() => null);
			if (res?.ok) return (await res.json()).version;
			await sleep(1_000);
		}
		return null;
	};
	try {
		const installed = run(pl, ["service", "install", "--port", "3203"], env);
		equal(installed.code, 0, `pl service install: ${tail(installed.out)}`);
		equal(await health(), OLD, "the service's version");
		const upgraded = run(pl, ["upgrade", "--version", NEW], env);
		console.log(upgraded.out);
		equal(upgraded.code, 1, `${OLD}'s pl upgrade exit code`);
		says(upgraded.out, `${NEW} didn't come up (${NEW} exited during the trial`);
		says(upgraded.out, "PRISMALENS_WORKSPACE_DIR is retired in 0.6.0");
		says(upgraded.out, `The database is restored and ${OLD} runs again.`);
		equal(await health(), OLD, "the service's version after the rollback");
		equal(version(pl, env), OLD, "pl --version after the rollback");
		equal(legacyRows(home), SEEDED, "rows after the rollback");
		ok(`service: ${OLD} rolls the trial back and serves the same rows`);
	} finally {
		run(pl, ["service", "uninstall"], env);
	}
}

// ---------------------------------------------------------------------------
// The custom home
// ---------------------------------------------------------------------------

const SCHEMA = join(ROOT, "packages/@prismalens/database/prisma/sqlite/schema");
const fromRoot = (path) => import(pathToFileURL(join(ROOT, path)).href);

/** A 0.6 home as the combined build left it: its migrations, made-up work and keys. */
async function combinedHome(home, folder) {
	const names = Object.keys(
		JSON.parse(
			readFileSync(
				join(
					ROOT,
					"apps/runtime/test/scenarios/fixtures/combined-build-migrations.json",
				),
				"utf8",
			),
		),
	);
	const migrationsDir = join(work, "combined-migrations");
	for (const name of names)
		cpSync(join(SCHEMA, name), join(migrationsDir, name), { recursive: true });
	for (const d of [join(home, "data"), join(home, "secrets"), folder])
		mkdirSync(d, { recursive: true });
	writeFileSync(
		join(home, "home.json"),
		JSON.stringify({
			format: 1,
			instanceId: randomUUID(),
			port: 6773,
			createdBy: "combined-build",
			createdAt: new Date().toISOString(),
		}),
	);
	writeFileSync(
		join(home, "secrets", "encryption.key"),
		randomBytes(32).toString("hex"),
		{ mode: 0o600 },
	);
	const databaseFile = join(home, "data", "prismalens.db");
	const { runMigrations } = await fromRoot(
		"apps/runtime/dist/src/store/migrator/runner.js",
	);
	await runMigrations({ databaseFile, migrationsDir });
	const { fillHome } = await fromRoot(
		"apps/runtime/test/scenarios/support/used-home.ts",
	);
	const db = new DatabaseSync(databaseFile);
	try {
		fillHome(db, folder);
	} finally {
		db.close();
	}
	return names.length;
}

/** The person's own words and choices; a serving app may stamp other columns. */
const THEIRS = {
	settings:
		"SELECT key, value FROM settings WHERE key LIKE 'made-up.%' ORDER BY key",
	projects: "SELECT id, fullName, url, removedAt FROM repositories ORDER BY id",
	threads:
		"SELECT id, title, status, parentId, repositoryId, groupId, pinnedAt, settledAt FROM threads ORDER BY id",
	events: "SELECT id, threadId, seq, event FROM thread_events ORDER BY id",
	messages:
		"SELECT id, fromId, toId, text, state FROM thread_messages ORDER BY id",
	sent: "SELECT id, threadId, text, state FROM queue_items ORDER BY id",
	schedules:
		"SELECT id, name, repositoryId, brief, recurrence, enabled FROM schedules ORDER BY id",
};

function theirs(home) {
	const copy = mkdtempSync(join(work, "read-"));
	const data = join(home, "data");
	for (const f of readdirSync(data))
		if (/^prismalens\.db(-wal|-shm)?$/.test(f))
			copyFileSync(join(data, f), join(copy, f));
	const db = new DatabaseSync(join(copy, "prismalens.db"));
	try {
		const read = (sql) =>
			db
				.prepare(sql)
				.all()
				.map((r) => ({ ...r }));
		return {
			rows: Object.fromEntries(
				Object.entries(THEIRS).map(([k, sql]) => [k, read(sql)]),
			),
			migrations: read("SELECT count(*) AS n FROM _prisma_migrations")[0].n,
		};
	} finally {
		db.close();
	}
}

/** The activation design's check of the backup, run by the old version's own node. */
const CHECK =
	"const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);for(const q of ['PRAGMA integrity_check','SELECT count(*) AS threads FROM threads','SELECT count(*) AS migrations FROM _prisma_migrations'])console.log(d.prepare(q).get())";

async function customFlow(mirror) {
	const p = person("custom");
	await legacyHome(p.defaultHome);
	installOld(p.env);
	const install = WIN
		? join(p.env.LOCALAPPDATA, "prismalens")
		: join(p.env.XDG_DATA_HOME, "prismalens");
	const pl = wrapperPl(
		WIN ? join(install, "bin") : join(p.home, ".local", "bin"),
	);
	equal(version(pl, p.env), OLD, "the installed predecessor");
	const untouched = inventory(p.defaultHome);

	const home = join(p.dir, "my data", "PrismaLens home");
	const backup = join(p.dir, "PrismaLens before 0.6.0");
	const migrations = await combinedHome(home, join(p.dir, "made up project"));
	const seeded = theirs(home);
	equal(
		Object.values(seeded.rows).map((r) => r.length),
		[2, 2, 2, 3, 1, 1, 1],
		"made-up rows",
	);
	const env = { ...p.env, PRISMALENS_HOME: home };

	// 1. Stopped.
	check(
		!existsSync(join(home, "run", "prismalens.lock")),
		"the home is in use",
	);
	// 2. Back up the whole home.
	if (WIN) {
		const r = sh("robocopy", [home, backup, "/E", "/XJ", "/R:1", "/W:1"], env);
		check(r.code < 8, `robocopy exited ${r.code}: ${tail(r.out)}`);
	} else cpSync(home, backup, { recursive: true });
	// 3. Check the backup on a second copy of its database.
	const second = mkdtempSync(join(p.dir, "pl-check-"));
	for (const f of readdirSync(join(backup, "data")))
		if (f.startsWith("prismalens.db"))
			copyFileSync(join(backup, "data", f), join(second, f));
	const node = join(
		install,
		"runtime",
		OLD,
		"node",
		...(WIN ? ["node.exe"] : ["bin", "node"]),
	);
	const checked = must(node, ["-e", CHECK, join(second, "prismalens.db")], env);
	says(checked, "integrity_check: 'ok'");
	says(checked, "threads: 2 ");
	says(checked, `migrations: ${migrations} `);
	check(existsSync(join(backup, "home.json")), "no home.json in the backup");
	check(
		existsSync(join(backup, "secrets", "encryption.key")),
		"no key in the backup",
	);
	// 4. Install, still stopped. prismalens.io serves this checkout's script on release day.
	const installEnv = { ...env, PRISMALENS_RELEASE_BASE_URL: mirror.baseUrl };
	const out = WIN
		? must(
				resolveWindowsPowerShell(),
				[
					"-NoProfile",
					"-ExecutionPolicy",
					"Bypass",
					"-File",
					join(ROOT, "scripts/install/install.ps1"),
					"-Version",
					NEW,
				],
				installEnv,
			)
		: must(
				"sh",
				[join(ROOT, "scripts/install/install.sh"), "--version", NEW],
				installEnv,
			);
	console.log(out);
	check(existsSync(join(install, "runtime", OLD)), `${OLD}'s runtime is gone`);
	equal(theirs(home), seeded, "the custom home after the install");
	// 5. Start once in a terminal.
	equal(version(pl, env), NEW, "pl --version");
	const server = await up(pl, env, 3204);
	check(server.code === null, `pl up exited ${server.code}: ${server.out}`);
	try {
		equal((await server.instance()).version, NEW, "the running version");
	} finally {
		await server.stop();
	}
	const after = theirs(home);
	equal(after.rows, seeded.rows, "the made-up rows");
	equal(
		after.migrations,
		readdirSync(SCHEMA, { withFileTypes: true }).filter((e) => e.isDirectory())
			.length,
		"migrations applied",
	);
	check(existsSync(join(home, "logs")), "no logs in the custom home");
	equal(inventory(p.defaultHome), untouched, "the default 0.5 home");
	equal(
		readdirSync(p.home).filter((n) => n.startsWith(".prismalens")),
		[".prismalens"],
		"homes beside the default",
	);
	ok(
		`custom: ${NEW} runs on ${home} with every row, and the 0.5 home is byte for byte as it was`,
	);
}

const FLOWS = {
	npm: npmFlow,
	"self-update": selfUpdateFlow,
	service: serviceFlow,
	custom: customFlow,
};

const [dir, ...flows] = process.argv.slice(2);
if (!dir || flows.length === 0 || flows.some((f) => !FLOWS[f])) {
	console.error(
		`usage: predecessor-upgrade-proof.mjs <dir-with-app-tarball> ${Object.keys(FLOWS).join("|")}...`,
	);
	process.exit(2);
}
let failed = 0;
const fail = (what, e) => {
	failed++;
	console.error(`[predecessor] FAIL ${what}: ${e?.stack ?? e}`);
};
let registry;
try {
	const mirror = await releases(resolve(dir));
	registry = await startLocalRegistry({
		dir: work,
		env: cleanEnv,
		proxy: true,
	});
	must("npm", ["publish", mirror.launchers[NEW], "--tag", "latest"], {
		...cleanEnv,
		NPM_CONFIG_USERCONFIG: registry.npmrc,
		NPM_CONFIG_REGISTRY: registry.registry,
	});
	for (const flow of flows) {
		try {
			await FLOWS[flow](mirror, registry);
		} catch (e) {
			fail(flow, e);
		}
	}
} catch (e) {
	fail("setup", e);
} finally {
	registry?.stop();
}
console.log(
	failed
		? `[predecessor] ${failed} failed, kept ${work}`
		: "[predecessor] ALL OK",
);
process.exit(failed ? 1 : 0);
