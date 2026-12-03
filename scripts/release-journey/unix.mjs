// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// What macOS and Linux share: the `install.sh` command, its receipt, and how processes are ended.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_PORT, LONG_MS, ok, sleep } from "./journey.mjs";
import { parseReceipt } from "./lib.mjs";

export const dataRoot = join(homedir(), ".local", "share", "prismalens");
const receiptPath = join(dataRoot, "receipt");
export const userPl = join(homedir(), ".local", "bin", "pl");

export const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** The advertised command, or the rehearsal's local script in the published one's place. */
function installerPipe(ctx, shArgs, env = "") {
	const source = ctx.flags.installer
		? `cat ${quoted(ctx.flags.installer)}`
		: "curl -fsSL https://prismalens.io/install.sh";
	return ctx.run(
		"bash",
		["-c", `set -o pipefail; ${source} | ${env}sh${shArgs}`],
		{ timeout: LONG_MS },
	);
}

/** True from the installer's first run until an uninstall took it all away again. */
let toRemove = false;

export function runInstaller(ctx) {
	toRemove = true;
	return installerPipe(
		ctx,
		"",
		ctx.flags.version ? `PRISMALENS_VERSION=${quoted(ctx.version)} ` : "",
	);
}

/** The receipt of a finished install of this run's version, with `pl` in place. */
export function installedReceipt(ctx) {
	const receipt = parseReceipt(readFileSync(receiptPath, "utf8"));
	if (receipt.version !== ctx.version)
		throw new Error(`receipt says ${receipt.version}, expected ${ctx.version}`);
	if (!existsSync(userPl)) throw new Error(`${userPl} is missing`);
	ctx.pl = userPl;
	return receipt;
}

export function refuseExisting(paths) {
	for (const path of [receiptPath, userPl, ...paths])
		if (existsSync(path))
			throw new Error(
				`${path} exists: the journey installs and uninstalls, so it needs a machine without PrismaLens`,
			);
}

export function uninstallScript(ctx, gone) {
	const r = installerPipe(ctx, " -s -- --uninstall");
	ctx.save("uninstall.txt", r.out);
	ok(r, "install.sh --uninstall");
	for (const path of [join(dataRoot, "runtime"), userPl, ...gone])
		if (existsSync(path)) throw new Error(`${path} survived the uninstall`);
	toRemove = false;
}

/** A run that failed after installing still leaves the machine ready for the next one. */
export function cleanupScript(ctx, gone) {
	if (toRemove) uninstallScript(ctx, gone);
}

/** Ends every process whose command line starts with `prefix`. */
export async function killUnder(ctx, prefix) {
	const pattern = `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
	// Only exit 1 says none is left; any other answer is a process or a failed query.
	const gone = () => ctx.run("pgrep", ["-f", pattern]).code === 1;
	ctx.run("pkill", ["-f", pattern]);
	for (let i = 0; i < 10; i++) {
		await sleep(1000);
		if (gone()) return;
	}
	ctx.run("pkill", ["-9", "-f", pattern]);
	await sleep(1000);
	if (!gone())
		throw new Error(`could not confirm that processes under ${prefix} ended`);
}

export function backendPid(ctx) {
	const pid = ok(
		ctx.run("lsof", ["-t", "-nP", `-iTCP:${APP_PORT}`, "-sTCP:LISTEN"]),
		"find the backend",
	).split(/\s+/)[0];
	return pid;
}

export const serve = (bin, args, env) =>
	spawn(bin, args, {
		env,
		stdio: "ignore",
		detached: true,
		timeout: LONG_MS,
	});

export function stopServer(child) {
	try {
		process.kill(-child.pid, "SIGTERM");
	} catch (error) {
		if (error.code !== "ESRCH") throw error;
	}
}
