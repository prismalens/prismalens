#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl service` on a real launchd user domain, installed through the npm launcher (#732, #1487): the
// plist's sh prelude caps service.log in place on every start and execs the launcher, the service
// answers /health with the stable runtime, and uninstall removes the agent, plist and listener.
//   node scripts/lib/service-proof-launchd.mjs <dir-with-app-tarball>
import { execFileSync, spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import {
	nightlyAfter,
	prepareLauncher,
	tarballVersion,
} from "./launcher-mirror.mjs";

const LABEL = "io.prismalens.server";
const PORT = 3190;
const LOG_CAP = 8 * 1024 * 1024;
// What one start may write on top of a freshly capped log.
const START_OUTPUT = 1024 * 1024;
const SEED_BYTES = 4 * LOG_CAP;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let installed = false;
const ok = (m) => console.log(`[service] OK   ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}

/** The launcher in `sh -c <prelude> <logPath> <launcher> up ...`; undefined for any other shape. */
function launcherOf(args, logPath) {
	const [shell, flag, prelude, zero, launcher, command] = args ?? [];
	return shell === "/bin/sh" &&
		flag === "-c" &&
		/(^|[\n;&|])\s*exec "\$@"\s*;?\s*$/.test(prelude ?? "") &&
		zero === logPath &&
		command === "up"
		? launcher
		: undefined;
}

const dir = resolve(process.argv[2] ?? "");
const tgzName = readdirSync(dir).find((f) =>
	/^prismalens-[0-9].*\.tgz$/.test(f),
);
if (!tgzName) throw new Error(`no prismalens-*.tgz in ${dir}`);
const tgz = join(dir, tgzName);
const work = realpathSync(mkdtempSync(join(tmpdir(), "pl-service-")));
const prefix = join(work, "prefix");
const workspace = join(work, "workspace");
const launcherDir = join(work, "launcher-cache");
const logPath = join(workspace, "logs", "service.log");

// Every ambient root moves under `work`, for this process and (through the shim) the launchd job.
const scratch = Object.fromEntries(
	[
		"HOME",
		"USERPROFILE",
		"LOCALAPPDATA",
		"APPDATA",
		"TEMP",
		"TMP",
		"TMPDIR",
		"XDG_CONFIG_HOME",
		"XDG_DATA_HOME",
		"XDG_CACHE_HOME",
		"XDG_STATE_HOME",
		"XDG_RUNTIME_DIR",
		...Object.keys(process.env).filter((k) => k.startsWith("XDG_")),
		"CODEX_HOME",
		"TURBO_CONFIG_DIR_PATH",
	].map((key) => [key, join(work, "ambient", key)]),
);
scratch.USERPROFILE = scratch.HOME;
scratch.TEMP = scratch.TMP = scratch.TMPDIR;
for (const path of Object.values(scratch)) mkdirSync(path, { recursive: true });
Object.assign(process.env, scratch, { PRISMALENS_HOME: workspace });

const uid = process.getuid();
const domain = `gui/${uid}`;
const target = `${domain}/${LABEL}`;
const agent = join("Library", "LaunchAgents", `${LABEL}.plist`);
const plistPath = join(scratch.HOME, agent);
const userPlist = join(userInfo().homedir, agent);
const shim = join(work, "shim");
const env = {
	...process.env,
	PATH: `${shim}:${join(prefix, "bin")}:${process.env.PATH}`,
	PRISMALENS_INSTALL_DIR: launcherDir,
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
};
const run = (file, args, opts = {}) => {
	const r = spawnSync(file, args, { env, encoding: "utf8", ...opts });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const printed = () => run("launchctl", ["print", target]);
const loaded = () => printed().code === 0;
const field = (name) =>
	Number(new RegExp(`^\\s*${name} = (\\d+)$`, "m").exec(printed().out)?.[1]);
const pl = (...args) =>
	run(join(prefix, "bin", "pl"), args, { timeout: 900_000 });
const answers = () =>
	fetch(`http://127.0.0.1:${PORT}/health`, {
		signal: AbortSignal.timeout(2000),
	})
		.then((r) => (r.ok ? r.json() : null))
		.catch(() => null);

/** Whether something still accepts a TCP connection on the port; only a refusal says the listener closed. */
const listening = () =>
	new Promise((resolve) => {
		const socket = createConnection({ host: "127.0.0.1", port: PORT });
		socket.setTimeout(2000, () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("error", (e) => resolve(e.code !== "ECONNREFUSED"));
	});

async function until(what, cond, ms = 120_000) {
	const deadline = Date.now() + ms;
	while (!(await cond())) {
		check(Date.now() < deadline, `timed out: ${what}\n${printed().out}`);
		await sleep(250);
	}
}

async function health() {
	let body;
	await until(`/health on ${PORT}`, async () => {
		body = await answers();
		return body?.version;
	});
	return body.version;
}

/** `pl service install` starts the job before anyone can edit its plist, so bootstrap edits it. */
function writeShim() {
	const quote = (v) => `'${v.replaceAll("'", "'\\''")}'`;
	mkdirSync(shim, { recursive: true });
	const path = join(shim, "launchctl");
	writeFileSync(
		path,
		[
			"#!/bin/sh",
			`if [ "$1" = bootstrap ]; then`,
			...Object.entries(scratch).map(
				([key, value]) =>
					`  plutil -replace EnvironmentVariables.${key} -string ${quote(value)} "$3" || exit 1`,
			),
			"fi",
			`exec /bin/launchctl "$@"`,
			"",
		].join("\n"),
	);
	chmodSync(path, 0o755);
}

function install() {
	const r = pl(
		"service",
		"install",
		"--port",
		String(PORT),
		"--home",
		workspace,
	);
	check(r.code === 0, `pl service install: ${r.out.slice(-800)}`);
}

/** Grows the live log past the cap, ending in a marker the capped tail must keep. */
function seed(name) {
	const marker = `seed-end ${name} ${Date.now()}`;
	const { ino } = statSync(logPath);
	appendFileSync(
		logPath,
		`${`${"x".repeat(127)}\n`.repeat(SEED_BYTES / 128)}${marker}\n`,
	);
	return { marker, ino };
}

/** The live log was truncated where it is and appended to; its old tail is in service.log.1. */
function checkCapped(start, { marker, ino }) {
	const live = readFileSync(logPath);
	const old = readFileSync(`${logPath}.1`);
	check(
		live.length <= LOG_CAP + START_OUTPUT,
		`${start}: service.log is ${live.length} bytes`,
	);
	check(statSync(logPath).ino === ino, `${start}: service.log was replaced`);
	check(live.length > 0, `${start}: nothing was appended to service.log`);
	check(!live.includes(0), `${start}: service.log has a sparse gap`);
	check(!live.includes(marker), `${start}: service.log was not truncated`);
	check(
		old.length <= LOG_CAP,
		`${start}: service.log.1 is ${old.length} bytes`,
	);
	check(old.includes(marker), `${start}: service.log.1 lost the latest lines`);
	ok(`${start}: capped in place, ${live.length} bytes, tail kept`);
}

async function restarted(start, seeded, oldPid, trigger) {
	trigger();
	await until(`a new process after ${start}`, () => {
		const pid = field("pid");
		return pid && pid !== oldPid;
	});
	await health();
	checkCapped(start, seeded);
}

async function crashLoop() {
	const missing = join(work, "no-spa");
	const failure = `No SPA at ${missing}`;
	check(run("launchctl", ["bootout", target]).code === 0, "bootout failed");
	await until("the agent to unload", async () => {
		return !loaded() && !(await listening());
	});
	const set = run("plutil", [
		"-replace",
		"EnvironmentVariables.PRISMALENS_STATIC_DIR",
		"-string",
		missing,
		plistPath,
	]);
	check(set.code === 0, `plutil -replace: ${set.out}`);
	let seeded = seed("crash loop start");
	const boot = run("launchctl", ["bootstrap", domain, plistPath]);
	check(boot.code === 0, `launchctl bootstrap: ${boot.out}`);

	let capped = false;
	let reseededAt;
	await until(
		"six restarts of the failing service",
		() => {
			const size = statSync(logPath).size;
			const runs = field("runs") || 0;
			if (size <= LOG_CAP + START_OUTPUT) capped = true;
			else check(!capped, `the crash loop grew service.log to ${size} bytes`);
			// A second oversize mid-loop: a restart, not only the first start, must cap it.
			if (capped && !reseededAt && runs >= 3) {
				checkCapped("first crash-loop start", seeded);
				seeded = seed("mid loop");
				reseededAt = runs;
				capped = false;
			}
			return capped && reseededAt && runs >= Math.max(7, reseededAt + 2);
		},
		180_000,
	);
	checkCapped("crash-loop restart", seeded);
	check(
		readFileSync(logPath, "utf8").includes(failure),
		`service.log lost the latest failure "${failure}"`,
	);
	ok(`${field("runs") - 1} restarts stayed capped and kept "${failure}"`);
}

async function main() {
	check(
		!loaded() && !existsSync(userPlist) && !(await listening()),
		`${LABEL} is installed or port ${PORT} is taken; refusing to touch it`,
	);
	const stable = tarballVersion(tgz);
	const release = prepareLauncher({
		tgz,
		work: join(work, "release"),
		releases: [
			{ version: stable, launcher: true },
			{ version: nightlyAfter(stable) },
		],
	});
	env.PRISMALENS_RELEASE_BASE_URL = release.baseUrl;
	execFileSync(
		"npm",
		[
			"install",
			"-g",
			"--prefix",
			prefix,
			"--no-audit",
			"--no-fund",
			release.launchers[stable],
		],
		{ env, stdio: ["ignore", "ignore", "inherit"] },
	);
	writeShim();
	installed = true;
	install();

	const json = run("plutil", ["-convert", "json", "-o", "-", plistPath]);
	check(json.code === 0, `plutil -convert: ${json.out}`);
	const plist = JSON.parse(json.out);
	const launcher = join(
		prefix,
		"lib",
		"node_modules",
		"prismalens",
		"dist",
		"bin",
		"prismalens.js",
	);
	check(
		plist.StandardOutPath === logPath && plist.StandardErrorPath === logPath,
		`the plist logs to ${plist.StandardOutPath}, not ${logPath}`,
	);
	const program = launcherOf(plist.ProgramArguments, logPath);
	check(
		program &&
			existsSync(program) &&
			realpathSync(program) === realpathSync(launcher),
		`the plist does not exec the launcher ${launcher} from its prelude: ${JSON.stringify(plist.ProgramArguments)}`,
	);
	check(!program.startsWith(launcherDir), "the plist runs a cached runtime");
	for (const [key, value] of [
		["PRISMALENS_RELEASE_BASE_URL", release.baseUrl],
		["PRISMALENS_INSTALL_DIR", launcherDir],
	])
		check(
			plist.EnvironmentVariables?.[key] === value,
			`the plist's ${key} is not ${value}`,
		);
	const lint = run("plutil", ["-lint", plistPath]);
	check(lint.code === 0, `plutil -lint: ${lint.out}`);
	check(loaded(), `launchctl print ${target} finds no agent after the install`);
	ok(
		`the agent execs the launcher (${program}), carries the mirror and cache, and lints`,
	);

	check(
		(await health()) === stable,
		"the service does not run the stable runtime",
	);
	ok(`the service answers /health on ${PORT} with ${stable}`);

	let seeded = seed("pl service install");
	await restarted("pl service install", seeded, field("pid"), install);

	seeded = seed("kickstart -k");
	await restarted("kickstart -k", seeded, field("pid"), () => {
		const r = run("launchctl", ["kickstart", "-k", target]);
		check(r.code === 0, `launchctl kickstart -k: ${r.out}`);
	});

	seeded = seed("KeepAlive");
	const pid = field("pid");
	check(pid > 0, `no pid to kill:\n${printed().out}`);
	await restarted("KeepAlive after kill -9", seeded, pid, () =>
		process.kill(pid, "SIGKILL"),
	);

	await crashLoop();

	const un = pl("service", "uninstall");
	check(un.code === 0, `pl service uninstall: ${un.out.slice(-400)}`);
	check(
		!existsSync(plistPath),
		"the plist is still on disk after the uninstall",
	);
	// bootout returns while launchd is still tearing the job down.
	await until("the agent to unload", () => !loaded(), 30_000);
	await until(
		`port ${PORT} to close`,
		async () => !(await listening()),
		30_000,
	);
	ok("uninstalled: the agent, its plist and the listener are gone");
}

main()
	.catch((e) => {
		failed++;
		console.error(`[service] FAIL ${e?.message ?? e}`);
		if (!installed) return;
		console.error(printed().out);
		if (existsSync(logPath))
			console.error(
				readFileSync(logPath, "utf8")
					.slice(-8000)
					.split("\n")
					.slice(-60)
					.join("\n"),
			);
	})
	.finally(() => {
		if (failed) {
			if (installed) pl("service", "uninstall");
			console.error(`[service] kept ${work}`);
		} else rmSync(work, { recursive: true, force: true });
		process.exit(failed ? 1 : 0);
	});
