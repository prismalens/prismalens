#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl service` on the real Windows Task Scheduler, installed through the npm launcher into a path
// with spaces: the registered task, no window, restarts after a crash and after the supervisor is
// killed, stop, start, `pl upgrade`, the capped log, and an uninstall that leaves nothing. It uses
// its own task name, home and port, so it can run beside a real service. Takes about 15 minutes,
// most of it waiting for two ticks of the 5-minute trigger.
//   node scripts/lib/service-proof-schtasks.mjs <dir-with-app-tarball>
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveWindowsPowerShell } from "../../packages/@prismalens/config/src/utils/windows-powershell.ts";
import {
	nightlyAfter,
	prepareLauncher,
	tarballVersion,
} from "./launcher-mirror.mjs";
import { logProof, scratchRoots, until } from "./service-proof-log.mjs";

const TICK_MS = 5 * 60_000;
const ok = (m) => console.log(`[service] OK   ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== "win32") throw new Error("this proof is Windows only");
const dir = resolve(process.argv[2] ?? "");
const tgzName = readdirSync(dir).find((f) =>
	/^prismalens-[0-9].*\.tgz$/.test(f),
);
if (!tgzName) throw new Error(`no prismalens-*.tgz in ${dir}`);
const tgz = join(dir, tgzName);

const TASK = `PrismaLens-test-${randomBytes(6).toString("hex")}`;
const work = realpathSync.native(
	mkdtempSync(join(tmpdir(), "pl service proof-")),
);
const prefix = join(work, "npm prefix");
const workspace = join(work, "my workspace");
const launcherDir = join(work, "launcher cache");
const logPath = join(workspace, "logs", "service.log");
const schtasksExe = join(process.env.SystemRoot, "System32", "schtasks.exe");
const powershell = resolveWindowsPowerShell();
const scratch = scratchRoots(work);
const unitPath = join(
	scratch.LOCALAPPDATA,
	"prismalens-service",
	"service.json",
);
const env = {
	...process.env,
	...scratch,
	PATH: `${prefix};${process.env.PATH}`,
	PRISMALENS_HOME: workspace,
	PRISMALENS_SERVICE_TASK: TASK,
	PRISMALENS_INSTALL_DIR: launcherDir,
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
};
const run = (file, args, opts = {}) => {
	const r = spawnSync(file, args, {
		encoding: "utf8",
		windowsHide: true,
		...opts,
	});
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const launcher = join(
	prefix,
	"node_modules",
	"prismalens",
	"dist",
	"bin",
	"prismalens.js",
);
const pl = (...args) =>
	run(process.execPath, [launcher, ...args], { env, timeout: 900_000 });
function plOk(...args) {
	const r = pl(...args);
	check(r.code === 0, `pl ${args.join(" ")}: ${r.out.slice(-1200)}`);
	return r.out;
}
const schtasks = (...args) => run(schtasksExe, args);
const ps = (script) => {
	const r = run(powershell, [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		script,
	]);
	check(r.code === 0, `PowerShell: ${r.out}`);
	return r.out.trim();
};
/** Task Scheduler's own view: state, last result and times, as JSON. */
const taskInfo = () =>
	JSON.parse(
		ps(
			`$t = Get-ScheduledTask -TaskName '${TASK}'; $i = $t | Get-ScheduledTaskInfo; ConvertTo-Json @{ state = [string]$t.State; result = $i.LastTaskResult; last = $i.LastRunTime.ToString('o'); next = $i.NextRunTime.ToString('o') }`,
		),
	);

/** Every process of this run, by its scratch path in the command line, and those under them. */
function processes() {
	const all = JSON.parse(
		ps(
			"$w = @{}; Get-Process | ForEach-Object { $w[$_.Id] = [int64]$_.MainWindowHandle }; ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ForEach-Object { @{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; name = $_.Name; line = [string]$_.CommandLine; window = $w[[int]$_.ProcessId] } })",
		),
	);
	const mine = new Set(
		all.filter((p) => p.line.includes(work)).map((p) => p.pid),
	);
	mine.delete(process.pid);
	for (let size = -1; size !== mine.size; ) {
		size = mine.size;
		for (const p of all) if (mine.has(p.parent)) mine.add(p.pid);
	}
	return all.filter((p) => mine.has(p.pid));
}

const unit = () => JSON.parse(readFileSync(unitPath, "utf8"));
/** One request on the supervisor's pipe, with its token unless told otherwise; "" when refused. */
/** The pipe's protocol (pipeProof in windows-service.ts): the reply's body, or "" when unproven. */
async function ask(request, token = unit().token) {
	const { createHash, createHmac, randomBytes } = await import("node:crypto");
	const proof = (key, ...parts) =>
		createHmac("sha256", key).update(parts.join("|")).digest("hex");
	const id = createHash("sha256")
		.update(unit().token)
		.digest("hex")
		.slice(0, 32);
	const mine = randomBytes(16).toString("hex");
	return new Promise((done) => {
		const socket = connect(`\\\\.\\pipe\\prismalens-service-${id}`);
		let got = "";
		let theirs = null;
		socket.on("error", () => {});
		socket.on("data", (d) => {
			got += d;
			if (theirs !== null || !got.includes("\n")) return;
			theirs = got.slice(0, got.indexOf("\n"));
			got = got.slice(theirs.length + 1);
			socket.write(
				`${mine} ${request} ${proof(token, "caller", theirs, mine, request)}\n`,
			);
		});
		socket.on("close", () => {
			const space = got.indexOf(" ");
			const body = got.slice(space + 1);
			const ok =
				space > 0 &&
				got.slice(0, space) ===
					proof(unit().token, "supervisor", mine, theirs, body);
			done(ok ? body : "");
		});
	});
}
async function supervisor() {
	const reply = existsSync(unitPath) ? await ask("status") : "";
	return reply ? JSON.parse(reply) : null;
}

const freePort = () =>
	new Promise((done) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => done(port));
		});
	});
let PORT;
const answers = () =>
	fetch(`http://127.0.0.1:${PORT}/health`, {
		signal: AbortSignal.timeout(2000),
	})
		.then((r) => (r.ok ? r.json() : null))
		.catch(() => null);
const detail = () =>
	`${schtasks("/Query", "/TN", TASK, "/V", "/FO", "LIST").out}\n${existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-4000) : "no service.log"}`;
const wait = (what, cond, ms = 120_000) => until(what, cond, { ms, detail });
async function health() {
	let body;
	await wait(`/health on ${PORT}`, async () => {
		body = await answers();
		return body?.version;
	});
	return body.version;
}
const closed = (why) =>
	wait(
		`port ${PORT} to close after ${why}`,
		async () => !(await answers()),
		30_000,
	);
const released = () => !existsSync(join(workspace, "run", "prismalens.lock"));

/** Task Scheduler passes none of this shell's environment on, so the launcher itself sets it. */
function isolateLauncher(nodeOption) {
	const text = readFileSync(launcher, "utf8");
	const line = `Object.assign(process.env, ${JSON.stringify({ ...scratch, NODE_OPTIONS: nodeOption })});`;
	const at = text.startsWith("#!") ? text.indexOf("\n") + 1 : 0;
	writeFileSync(launcher, `${text.slice(0, at)}${line}\n${text.slice(at)}`);
}

async function main() {
	PORT = await freePort();
	check(schtasks("/Query", "/TN", TASK).code !== 0, `${TASK} already exists`);
	console.log(`[service] task ${TASK}, port ${PORT}, under ${work}`);
	const stable = tarballVersion(tgz);
	const nightly = nightlyAfter(stable);
	const release = prepareLauncher({
		tgz,
		work: join(work, "release"),
		releases: [{ version: stable, launcher: true }, { version: nightly }],
	});
	env.PRISMALENS_RELEASE_BASE_URL = release.baseUrl;
	execFileSync(
		process.env.ComSpec,
		[
			"/d",
			"/c",
			"npm",
			"install",
			"-g",
			"--prefix",
			prefix,
			"--no-audit",
			"--no-fund",
			release.launchers[stable],
		],
		{ env, stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
	);
	const log = logProof({ work, logPath, ok });
	isolateLauncher(log.nodeOption);

	plOk("service", "install", "--port", String(PORT), "--home", workspace);
	check((await health()) === stable, `the service does not run ${stable}`);
	check(
		unit().program.join("|") === [process.execPath, launcher].join("|"),
		`the service stores ${unit().program}`,
	);
	check(
		existsSync(join(launcherDir, "npm")) &&
			!existsSync(join(scratch.LOCALAPPDATA, "prismalens")),
		"the task fetched a runtime of its own instead of using the install's",
	);
	const xml = schtasks("/Query", "/TN", TASK, "/XML").out.replaceAll("\0", "");
	for (const part of [
		"<LogonTrigger>",
		"<LogonType>InteractiveToken</LogonType>",
		"<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>",
		"<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
		"<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
		"<Interval>PT5M</Interval>",
	])
		check(xml.includes(part), `the registered task lacks ${part}:\n${xml}`);
	check(!xml.includes("HighestAvailable"), "the task asks for elevation");
	ok(
		`installed: Task Scheduler runs npm's launcher from a path with spaces, and ${stable} answers on ${PORT}`,
	);

	const first = processes();
	const windows = first.filter((p) => p.window);
	check(first.length > 0, "found none of the service's processes");
	check(
		windows.length === 0,
		`these show a window: ${JSON.stringify(windows)}`,
	);
	ok(
		`no window: ${first.map((p) => p.name).join(", ")} (${first.length} processes)`,
	);

	check(
		(await ask("stop", "wrong")) === "" &&
			(await supervisor())?.state === "running",
		"a request without the token was answered or obeyed",
	);
	ok("the pipe ignores a request without the token");

	const status = plOk("service", "status");
	check(
		status.includes(TASK) &&
			status.includes("starts when you sign in") &&
			status.includes("pl service stop"),
		`pl service status: ${status}`,
	);

	// A crash: the app's process is killed, and only it.
	let before = await supervisor();
	let seeded = log.seed("crash");
	process.kill(before.child, "SIGKILL");
	let after;
	await wait("a new app after the crash", async () => {
		after = await supervisor();
		return after?.child && after.child !== before.child;
	});
	await health();
	log.checkCapped("restart after a crash", seeded);
	check(after.pid === before.pid, "the supervisor was replaced too");
	ok("a killed app is started again by the same supervisor");
	await log.forcedSweep(async () => (await supervisor())?.child);

	// A tick of the 5-minute trigger that finds the service running.
	const { next } = taskInfo();
	before = await supervisor();
	const ids = (list) =>
		list
			.map((p) => p.pid)
			.sort()
			.join();
	const during = [];
	const steady = ids(processes());
	console.log(`[service] waiting for the tick at ${next}`);
	await sleep(Math.max(0, Date.parse(next) - Date.now() - 5_000));
	while (Date.now() < Date.parse(next) + 20_000) {
		const list = processes();
		if (ids(list) !== steady) during.push(list);
	}
	check(Date.parse(taskInfo().next) > Date.parse(next), "the tick never came");
	check(
		during.length === 0 && ids(processes()) === steady,
		`the tick changed the processes: ${JSON.stringify(during)}`,
	);
	check((await supervisor()).pid === before.pid, "the tick replaced it");
	ok("a tick while it runs starts no process and no window");

	// The supervisor is killed: the app must not outlive it, and the next tick brings both back.
	process.kill(before.pid, "SIGKILL");
	await closed("the supervisor was killed");
	await wait("the task to end", () => taskInfo().state === "Ready", 30_000);
	const killed = taskInfo();
	console.log(
		`[service] the supervisor was killed with a non-zero exit; Task Scheduler's last result is ${killed.result}`,
	);
	check(
		killed.result === 0,
		`conhost reported ${killed.result}; restart-on-failure may be usable after all`,
	);
	const gone = Date.now();
	await wait(
		"the next tick to bring the service back",
		supervisor,
		TICK_MS + 60_000,
	);
	check((await health()) === stable, "the service came back wrong");
	ok(
		`a killed supervisor takes its app with it and is back after ${Math.round((Date.now() - gone) / 1000)}s`,
	);

	// Ending the task in Task Scheduler is a clean stop too.
	check(schtasks("/End", "/TN", TASK).code === 0, "schtasks /End failed");
	await closed("schtasks /End");
	await wait("the lock to be released", released, 15_000);
	await wait(
		"the supervisor to end",
		async () => !(await supervisor()),
		15_000,
	);
	plOk("service", "start");
	ok("ending the task stops the app cleanly, and pl service start starts it");

	plOk("service", "stop");
	check(!(await answers()), "the service still answers after pl service stop");
	check(released(), "pl service stop left the workspace lock");
	check(taskInfo().state === "Disabled", `the task is ${taskInfo().state}`);
	ok("pl service stop releases the lock and disables the task");

	// A crash loop: waits between starts, says why, and is reported.
	const good = readFileSync(unitPath, "utf8");
	const missing = join(work, "no-spa");
	const bad = unit();
	bad.env.PRISMALENS_STATIC_DIR = missing;
	writeFileSync(unitPath, JSON.stringify(bad));
	check(
		schtasks("/Change", "/TN", TASK, "/ENABLE").code === 0 &&
			schtasks("/Run", "/TN", TASK).code === 0,
		"could not start the failing service",
	);
	await wait("three starts of the failing app", async () => {
		const s = await supervisor();
		return s?.starts >= 3 && s.state === "waiting";
	});
	const failing = pl("service", "status");
	check(
		failing.code === 1 && failing.out.includes("being started again"),
		`status of a failing service: ${failing.out}`,
	);
	check(
		readFileSync(logPath, "utf8").includes(`No SPA at ${missing}`),
		"service.log lost the failure",
	);
	plOk("service", "stop");
	writeFileSync(unitPath, good);
	plOk("service", "start");
	ok("a failing app is retried, reported by status, and stopped while waiting");

	plOk("upgrade", "--channel", "nightly", "--version", nightly);
	check((await health()) === nightly, "pl upgrade did not move the service");
	seeded = log.seed("restart");
	plOk("service", "restart");
	check((await health()) === nightly, "a restart left the new version");
	log.checkCapped("pl service restart", seeded);
	ok(`pl upgrade keeps the same task: it runs ${nightly}, and after a restart`);

	plOk("service", "uninstall");
	check(schtasks("/Query", "/TN", TASK).code !== 0, "the task is still there");
	check(!existsSync(unitPath), "the service file is still there");
	await closed("the uninstall");
	await wait("every process to end", () => processes().length === 0, 30_000);
	ok("uninstalled: no task, no service file, no process");
}

let failed = false;
try {
	await main();
} catch (e) {
	failed = true;
	console.error(`[service] FAIL ${e?.message ?? e}`);
	console.error(detail());
} finally {
	schtasks("/End", "/TN", TASK);
	schtasks("/Delete", "/TN", TASK, "/F");
	for (const p of processes()) run("taskkill", ["/PID", String(p.pid), "/F"]);
	const left = schtasks("/Query", "/FO", "CSV", "/NH")
		.out.split("\n")
		.filter((line) => line.includes("PrismaLens-test"));
	console.log(`[service] PrismaLens-test tasks left: ${left.length}`);
	if (left.length) failed = true;
	if (failed) console.error(`[service] kept ${work}`);
	else
		rmSync(work, {
			recursive: true,
			force: true,
			maxRetries: 20,
			retryDelay: 500,
		});
}
process.exit(failed ? 1 : 0);
