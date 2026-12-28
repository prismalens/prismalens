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
 */
import { spawn } from "node:child_process";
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
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { spawnSync } from "cross-spawn";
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

const cleanEnv = Object.fromEntries(
	Object.entries(process.env).filter(
		([k]) => !/^(npm_|PRISMALENS_)/i.test(k),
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
		const { bin } = JSON.parse(
			readFileSync(join(dir, "package.json"), "utf8"),
		);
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
	threads: {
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
			"powershell",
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
	check(process.env.CI && !WIN, "the service flow needs a throwaway CI account");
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
		says(
			upgraded.out,
			`${NEW} didn't come up (${NEW} exited during the trial`,
		);
		says(upgraded.out, "PRISMALENS_WORKSPACE_DIR is retired in 0.6.0");
		says(
			upgraded.out,
			`The database is restored and ${OLD} runs again.`,
		);
		equal(await health(), OLD, "the service's version after the rollback");
		equal(version(pl, env), OLD, "pl --version after the rollback");
		equal(legacyRows(home), SEEDED, "rows after the rollback");
		ok(`service: ${OLD} rolls the trial back and serves the same rows`);
	} finally {
		run(pl, ["service", "uninstall"], env);
	}
}

const FLOWS = {
	npm: npmFlow,
	"self-update": selfUpdateFlow,
	service: serviceFlow,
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
	failed ? `[predecessor] ${failed} failed, kept ${work}` : "[predecessor] ALL OK",
);
process.exit(failed ? 1 : 0);
