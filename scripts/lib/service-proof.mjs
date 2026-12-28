#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl service` on real systemd, installed through the npm launcher (#732, #717): verify, channel
// switch, one clean shutdown per SIGTERM, and service.log capped in place by a restart, the hourly
// sweep and a failing loop (#1487).
//   node scripts/lib/service-proof.mjs <dir-with-app-tarball>
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	nightlyAfter,
	prepareLauncher,
	tarballVersion,
} from "./launcher-mirror.mjs";
import {
	disposableUserRefusal,
	logProof,
	scratchRoots,
	until,
} from "./service-proof-log.mjs";
import { stopsOnce } from "./service-stops.mjs";

const UNIT = "prismalens.service";
const PORT = 3190;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (m) => console.log(`[service] OK   ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}

const refused = disposableUserRefusal({
	env: process.env,
	uid: process.getuid?.(),
	// lstat, so a dangling unit symlink counts too.
	exists: (path) => Boolean(lstatSync(path, { throwIfNoEntry: false })),
	systemctl: (...args) => {
		const r = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });
		return { code: r.status, out: r.stdout ?? "" };
	},
});
if (refused) throw new Error(`[service] refusing to run: ${refused}`);

const dir = resolve(process.argv[2] ?? "");
const tgzName = readdirSync(dir).find((f) =>
	/^prismalens-[0-9].*\.tgz$/.test(f),
);
if (!tgzName) throw new Error(`no prismalens-*.tgz in ${dir}`);
const tgz = join(dir, tgzName);
const work = mkdtempSync(join(tmpdir(), "pl-service-"));
const stable = tarballVersion(tgz);
const nightly = nightlyAfter(stable);
const release = prepareLauncher({
	tgz,
	work: join(work, "release"),
	releases: [{ version: stable, launcher: true }, { version: nightly }],
});
const prefix = join(work, "prefix");
const workspace = join(work, "workspace");
const launcherDir = join(work, "launcher-cache");
const signals = join(work, "signals.log");
const logPath = join(workspace, "logs", "service.log");
const scratch = scratchRoots(work);
// `pl` keeps the disposable account's HOME, where its manager finds the unit, and its bus.
const {
	HOME: _home,
	USERPROFILE: _profile,
	XDG_RUNTIME_DIR: _runtime,
	...cliScratch
} = scratch;
// The CLI writes its unit where the manager searches; the scratch XDG root is the service's alone.
Object.assign(process.env, cliScratch, {
	XDG_CONFIG_HOME: join(homedir(), ".config"),
	PRISMALENS_HOME: workspace,
});
const unitDir = join(homedir(), ".config", "systemd", "user");
const dropInDir = join(unitDir, `${UNIT}.d`);
const dropIn = join(dropInDir, "service-proof.conf");
const log = logProof({ work, logPath, ok });
const preload = join(work, "signal-log.mjs");
writeFileSync(
	preload,
	`import { appendFileSync } from "node:fs";
const log = (how) => appendFileSync(${JSON.stringify(signals)}, \`\${process.pid} \${how}\\n\`);
const count = () => log("SIGTERM");
process.on("SIGTERM", count);
// Leaves when the app's own listeners do, so the app's final re-raise still ends the process by SIGTERM.
process.on("removeListener", (event) => {
	if (event === "SIGTERM" && process.listenerCount("SIGTERM") === 1) process.removeListener("SIGTERM", count);
});
process.on("message", (m) => m === "prismalens:stop" && log("stop request"));
`,
);
const env = {
	...process.env,
	PATH: `${join(prefix, "bin")}:${process.env.PATH}`,
	PRISMALENS_RELEASE_BASE_URL: release.baseUrl,
	PRISMALENS_INSTALL_DIR: launcherDir,
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
};
const run = (file, args, opts = {}) => {
	const r = spawnSync(file, args, { env, encoding: "utf8", ...opts });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const systemctl = (...args) => run("systemctl", ["--user", ...args]);
const show = (prop) =>
	systemctl("show", "-p", prop, "--value", UNIT).out.trim();
const pl = (...args) =>
	run(join(prefix, "bin", "pl"), args, { timeout: 900_000 });

async function health() {
	for (let i = 0; i < 240; i++) {
		const body = await fetch(`http://127.0.0.1:${PORT}/health`, {
			signal: AbortSignal.timeout(2000),
		})
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (body?.version) return body.version;
		await sleep(500);
	}
	throw new Error(`no /health on ${PORT}: ${systemctl("status", UNIT).out}`);
}

/** The service's own environment: scratch roots and the test preloads, on this unit alone. */
function writeDropIn(extra = {}) {
	const vars = {
		...scratch,
		NODE_OPTIONS: `--import=${pathToFileURL(preload).href} ${log.nodeOption}`,
		...extra,
	};
	mkdirSync(dropInDir, { recursive: true });
	writeFileSync(
		dropIn,
		[
			"[Service]",
			...Object.entries(vars).map(
				([key, value]) =>
					`Environment=${JSON.stringify(`${key}=${value}`).replaceAll("%", "%%")}`,
			),
			"",
		].join("\n"),
	);
}

function removeDropIn() {
	rmSync(dropIn, { force: true });
	try {
		rmdirSync(dropInDir);
	} catch {}
	systemctl("daemon-reload");
}

async function restartCaps() {
	const before = show("MainPID");
	const seeded = log.seed("systemctl restart");
	systemctl("restart", UNIT);
	await until("a new main pid", () => {
		const pid = show("MainPID");
		return pid !== "0" && pid !== before;
	});
	await health();
	log.checkCapped("systemctl restart", seeded);
}

/** A failure before the app boots, restarted by systemd until its start limit stops it. */
async function crashLoop() {
	const missing = join(work, "no-spa");
	const failure = `No SPA at ${missing}`;
	writeDropIn({ PRISMALENS_STATIC_DIR: missing });
	systemctl("daemon-reload");
	// Also clears the start-limit count the restarts above used up.
	systemctl("reset-failed", UNIT);
	let seeded = log.seed("crash loop start");
	const start = systemctl("start", UNIT);
	check(start.code === 0, `systemctl start: ${start.out}`);

	let capped = false;
	let reseeded = false;
	await until(
		"the failing service to reach its start limit",
		() => {
			const restarts = Number(show("NRestarts"));
			if (log.fits()) capped = true;
			else check(!capped, "the crash loop grew service.log past the cap");
			// A second oversize mid-loop: a restart, not only the first start, must cap it.
			if (capped && !reseeded && restarts >= 1) {
				log.checkCapped("first crash-loop start", seeded);
				seeded = log.seed("mid loop");
				reseeded = true;
				capped = false;
			}
			return capped && reseeded && show("ActiveState") === "failed";
		},
		{ ms: 180_000, detail: () => systemctl("status", UNIT).out },
	);
	log.checkCapped("crash-loop restart", seeded);
	check(
		readFileSync(logPath, "utf8").includes(failure),
		`service.log lost the latest failure "${failure}"`,
	);
	const restarts = Number(show("NRestarts"));
	check(
		restarts >= 4,
		`systemd restarted the failing service ${restarts} times`,
	);
	ok(`${restarts} restarts stayed capped and kept "${failure}"`);
}

/** The API process the launcher started: the main pid's child running the archive's app. */
function apiPid() {
	const main = show("MainPID");
	const children = run("pgrep", ["-P", main]).out.split("\n").filter(Boolean);
	const api = children.find((pid) =>
		readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(
			"app/dist/bin/prismalens.js",
		),
	);
	check(api, `no API child under the launcher (main pid ${main})`);
	return api;
}

/** Stops the service by `how`; the API must log one SIGTERM, release the lock and end as success. */
async function stopOnce(how, label) {
	const api = apiPid();
	if (how === "main")
		systemctl("kill", "--kill-whom=main", "--signal=SIGTERM", UNIT);
	else systemctl("stop", UNIT);
	for (let i = 0; i < 120 && show("ActiveState") !== "inactive"; i++)
		await sleep(500);
	check(
		show("ActiveState") === "inactive",
		`${label}: still ${show("ActiveState")}`,
	);
	const lines = readFileSync(signals, "utf8").split("\n");
	const seen = lines.filter((l) => l === `${api} SIGTERM`).length;
	const asked = lines.filter((l) => l === `${api} stop request`).length;
	// One shutdown either way. In a cgroup stop the launcher's request can land before the
	// signal; its synthetic SIGTERM then precedes the real one, which counts as no second stop.
	check(
		stopsOnce(how, seen, asked),
		`${label}: the API (pid ${api}) ran its SIGTERM listeners ${seen} time(s) and got ${asked} stop request(s)`,
	);
	check(
		show("ExecMainStatus") === "143",
		`${label}: the launcher exited ${show("ExecMainStatus")}, not 143 (SIGTERM through the shutdown hooks)`,
	);
	check(
		!existsSync(join(workspace, "run", "prismalens.lock")),
		`${label}: the workspace lock is still held`,
	);
	check(show("Result") === "success", `${label}: Result=${show("Result")}`);
	ok(
		`${label}: one shutdown in the API, the lock released, the launcher exited 143, Result=success`,
	);
}

async function main() {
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
	writeDropIn();
	const inst = pl(
		"service",
		"install",
		"--port",
		String(PORT),
		"--home",
		workspace,
	);
	check(inst.code === 0, `pl service install: ${inst.out.slice(-800)}`);

	const unitPath = join(homedir(), ".config", "systemd", "user", UNIT);
	const unit = readFileSync(unitPath, "utf8");
	const execStart = /^ExecStart="([^"]+)"/m.exec(unit)?.[1] ?? "";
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
		existsSync(execStart) && realpathSync(execStart) === realpathSync(launcher),
		`ExecStart runs ${execStart}, not the launcher ${launcher}`,
	);
	check(!execStart.startsWith(launcherDir), "ExecStart runs a cached runtime");
	for (const line of [
		`Environment="PRISMALENS_RELEASE_BASE_URL=${release.baseUrl}"`,
		`Environment="PRISMALENS_INSTALL_DIR=${launcherDir}"`,
	])
		check(unit.includes(line), `the unit lacks ${line}:\n${unit}`);
	const verify = run("systemd-analyze", ["--user", "verify", unitPath]);
	check(verify.code === 0, `systemd-analyze --user verify: ${verify.out}`);
	ok(
		`the unit runs the launcher (${execStart}), carries the mirror and cache, and verifies`,
	);

	check(
		(await health()) === stable,
		"the service does not run the stable runtime",
	);
	ok(`the service runs ${stable}`);
	await stopOnce("main", "SIGTERM to the launcher alone");
	systemctl("start", UNIT);
	check((await health()) === stable, "restart after the launcher's SIGTERM");

	const toNightly = pl("upgrade", "--channel", "nightly", "--version", nightly);
	check(
		toNightly.code === 0,
		`pl upgrade --channel nightly: ${toNightly.out.slice(-1200)}`,
	);
	check((await health()) === nightly, "the service did not switch to nightly");
	systemctl("restart", UNIT);
	check((await health()) === nightly, "a restart left the nightly pointer");
	ok(
		`pl upgrade --channel nightly --version ${nightly}: the service runs it, and again after a restart`,
	);

	const toStable = pl("upgrade", "--channel", "stable");
	check(
		toStable.code === 0,
		`pl upgrade --channel stable: ${toStable.out.slice(-1200)}`,
	);
	check(
		toStable.out.includes("stays on"),
		`pl upgrade --channel stable did not say it stays on ${nightly}: ${toStable.out.slice(-1200)}`,
	);
	check(
		(await health()) === nightly,
		"choosing stable moved the service off the nightly",
	);
	ok(
		`pl upgrade --channel stable: the channel is saved and the service stays on ${nightly}`,
	);

	const older = pl("upgrade", "--channel", "stable", "--version", stable);
	check(
		older.code === 1 && older.out.includes("is older than"),
		`pl upgrade --version ${stable} on a nightly was not refused: ${older.out.slice(-1200)}`,
	);
	check((await health()) === nightly, "a refused downgrade moved the service");
	ok(
		`pl upgrade --channel stable --version ${stable}: refused as a downgrade; the service stays on ${nightly}`,
	);

	await restartCaps();
	await log.forcedSweep(() => show("MainPID"));

	await stopOnce("cgroup", "systemctl stop (SIGTERM to the whole cgroup)");
	await crashLoop();
	const un = pl("service", "uninstall");
	check(
		un.code === 0 && !existsSync(unitPath),
		`pl service uninstall: ${un.out.slice(-400)}`,
	);
	ok("uninstalled");
}

main()
	.catch((e) => {
		failed++;
		console.error(`[service] FAIL ${e?.message ?? e}`);
		console.error(systemctl("status", UNIT).out);
		console.error(
			run("journalctl", ["--user", "-u", UNIT, "-n", "60", "--no-pager"]).out,
		);
	})
	.finally(() => {
		if (failed) pl("service", "uninstall");
		removeDropIn();
		if (failed) console.error(`[service] kept ${work}`);
		else rmSync(work, { recursive: true, force: true });
		process.exit(failed ? 1 : 0);
	});
