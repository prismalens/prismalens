// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What both service proofs share to show service.log capped in place (#1487): scratch roots, the
// oversized seed and its evidence, and a preload that fires the hourly sweep on request.
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const LOG_CAP = 8 * 1024 * 1024;
// What one start may write on top of a freshly capped log.
const START_OUTPUT = 1024 * 1024;
const SEED_BYTES = 4 * LOG_CAP;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}

// The systemd proof installs into HOME, so only a disposable CI account may run it: every
// answer is read-only, and any doubt refuses before anything is written.
export function disposableUserRefusal({ env, uid, exists, systemctl }) {
	if (env.Y4_SCRATCH_SERVICE_USER !== "1")
		return "Y4_SCRATCH_SERVICE_USER=1 is not set (a disposable CI account only)";
	const home = env.HOME;
	if (!home) return "HOME is not set";
	if (env.USERPROFILE !== home) return "USERPROFILE is not the scratch HOME";
	if (!uid || env.XDG_RUNTIME_DIR !== `/run/user/${uid}`)
		return `XDG_RUNTIME_DIR is not /run/user/<a non-root uid>: ${env.XDG_RUNTIME_DIR}`;
	const manager = systemctl("show-environment");
	if (manager.code !== 0 || !manager.out.split("\n").includes(`HOME=${home}`))
		return "the systemd user manager does not run with this HOME";
	const state = systemctl(
		"show",
		"-p",
		"LoadState",
		"--value",
		"prismalens.service",
	);
	if (state.code !== 0 || state.out.trim() !== "not-found")
		return `prismalens.service is already known to systemd: ${state.out.trim()}`;
	const unit = `${home}/.config/systemd/user/prismalens.service`;
	for (const path of [unit, `${unit}.d`, `${home}/.prismalens`])
		if (exists(path)) return `${path} already exists`;
}

/** Every ambient root a proof or its service could touch, each a folder under `work`. */
export function scratchRoots(work) {
	const roots = Object.fromEntries(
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
	roots.USERPROFILE = roots.HOME;
	roots.TEMP = roots.TMP = roots.TMPDIR;
	for (const path of Object.values(roots)) mkdirSync(path, { recursive: true });
	return roots;
}

export async function until(what, cond, { ms = 120_000, detail } = {}) {
	const deadline = Date.now() + ms;
	while (!(await cond())) {
		check(
			Date.now() < deadline,
			`timed out: ${what}\n${detail ? detail() : ""}`,
		);
		await sleep(250);
	}
}

// Test-only. The service's loops share one timer function, so a tick runs every hourly loop: the
// run workspace sweep, and the telemetry check, which the proofs turn off. Each keeps its schedule.
// Main thread only: the logger's worker has an hourly timer too, and would take the request first.
const preloadSource = (
	request,
) => `import { readFileSync, unlinkSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
const real = globalThis.setInterval;
const hourly = [];
globalThis.setInterval = function (callback, delay, ...args) {
	const armed = isMainThread && delay === 3_600_000 && hourly.push(() => callback(...args));
	if (armed) process.stdout.write("service-proof hourly loop " + armed + " armed " + Math.round(process.uptime() * 1000) + "ms into pid " + process.pid + "\\n");
	if (armed === 1) {
		real(() => {
			let ask;
			try { ask = readFileSync(${JSON.stringify(request)}, "utf8"); } catch { return; }
			unlinkSync(${JSON.stringify(request)});
			if (ask !== "tick") return process.stdout.write(ask);
			process.stdout.write("service-proof tick runs " + hourly.length + " hourly loops in pid " + process.pid + "\\n");
			for (const run of hourly) run();
		}, 250).unref();
	}
	return real.call(this, callback, delay, ...args);
};
`;

export function logProof({ work, logPath, ok }) {
	const request = join(work, "sweep-request");
	const preload = join(work, "sweep-tick.mjs");
	writeFileSync(preload, preloadSource(request));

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
			old.length === LOG_CAP,
			`${start}: service.log.1 is ${old.length} bytes, not ${LOG_CAP}`,
		);
		check(
			old.includes(marker),
			`${start}: service.log.1 lost the latest lines`,
		);
		ok(`${start}: capped in place, ${live.length} bytes, tail kept`);
	}

	/** The live log without the seeded filler, for a failure to show what the sweep did. */
	function whatTheServiceLogged() {
		const lines = readFileSync(logPath, "utf8")
			.split("\n")
			.filter((line) => line && !line.startsWith("xxx"));
		return `service.log is ${statSync(logPath).size} bytes; its last lines:\n${lines.slice(-30).join("\n")}`;
	}

	/** Hands the service's sweep process one request and waits for it to be taken. */
	async function ask(text) {
		writeFileSync(`${request}.tmp`, text);
		renameSync(`${request}.tmp`, request);
		await until(
			"the service to take the sweep request (no hourly sweep timer armed?)",
			() => !existsSync(request),
			{ ms: 30_000 },
		);
	}

	/** An oversized log under a running service is capped by the hourly sweep, with no restart. */
	async function forcedSweep(pid) {
		const name = "forced hourly sweep";
		const before = await pid();
		// Lets the boot sweeps finish, so the cap seen below is the tick's.
		await sleep(10_000);
		const seeded = seed(name);
		await sleep(2000);
		check(
			statSync(logPath).size > LOG_CAP + START_OUTPUT,
			`${name}: service.log was capped before the tick`,
		);
		await ask("tick");
		await until(
			`${name} to cap service.log`,
			() => statSync(logPath).size <= LOG_CAP + START_OUTPUT,
			{ detail: whatTheServiceLogged },
		);
		const line = `service-proof swept ${Date.now()}`;
		// Written by the service on its own stdout, so it lands where that descriptor appends.
		await ask(`${line}\n`);
		await until("the service's line in service.log", () =>
			readFileSync(logPath, "utf8").includes(line),
		);
		checkCapped(name, seeded);
		const ran = readFileSync(`${logPath}.1`, "utf8").match(
			/tick runs \d+ hourly loops/,
		);
		ok(
			`${name}: ${ran?.[0] ?? "the tick's loop count is not in the kept tail"}`,
		);
		check((await pid()) === before, `${name}: the service restarted`);
	}

	return {
		nodeOption: `--import=${pathToFileURL(preload).href}`,
		seed,
		checkCapped,
		forcedSweep,
		fits: () => statSync(logPath).size <= LOG_CAP + START_OUTPUT,
	};
}
