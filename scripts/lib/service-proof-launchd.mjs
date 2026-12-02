#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// `pl service` on a real launchd user domain, installed through the npm launcher (#732): the agent's
// plist runs the launcher with the mirror and cache in its environment, the service answers
// /health with the stable runtime, and `pl service uninstall` removes the agent, its plist and the listener.
//   node scripts/lib/service-proof-launchd.mjs <dir-with-app-tarball>
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	nightlyAfter,
	prepareLauncher,
	tarballVersion,
} from "./launcher-mirror.mjs";

const LABEL = "io.prismalens.server";
const PORT = 3190;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const ok = (m) => console.log(`[service] OK   ${m}`);
function check(cond, msg) {
	if (!cond) throw new Error(msg);
}

const dir = resolve(process.argv[2] ?? "");
const tgzName = readdirSync(dir).find((f) =>
	/^prismalens-[0-9].*\.tgz$/.test(f),
);
if (!tgzName) throw new Error(`no prismalens-*.tgz in ${dir}`);
const tgz = join(dir, tgzName);
const work = mkdtempSync(join(tmpdir(), "pl-service-"));
const stable = tarballVersion(tgz);
const release = prepareLauncher({
	tgz,
	work: join(work, "release"),
	releases: [
		{ version: stable, launcher: true },
		{ version: nightlyAfter(stable) },
	],
});
const prefix = join(work, "prefix");
const workspace = join(work, "workspace");
const launcherDir = join(work, "launcher-cache");
const uid = process.getuid();
const target = `gui/${uid}/${LABEL}`;
const plistPath = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const env = {
	...process.env,
	PATH: `${join(prefix, "bin")}:${process.env.PATH}`,
	PRISMALENS_RELEASE_BASE_URL: release.baseUrl,
	PRISMALENS_LAUNCHER_DIR: launcherDir,
	PRISMALENS_TELEMETRY: "off",
	PRISMALENS_UPDATE_CHECK: "off",
};
const run = (file, args, opts = {}) => {
	const r = spawnSync(file, args, { env, encoding: "utf8", ...opts });
	return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const loaded = () => run("launchctl", ["print", target]).code === 0;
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

async function health() {
	for (let i = 0; i < 240; i++) {
		const body = await answers();
		if (body?.version) return body.version;
		await sleep(500);
	}
	throw new Error(
		`no /health on ${PORT}: ${run("launchctl", ["print", target]).out}`,
	);
}

async function main() {
	check(
		!loaded() && !existsSync(plistPath),
		`${LABEL} is already installed; refusing to replace the operator's service`,
	);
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
	const inst = pl(
		"service",
		"install",
		"--port",
		String(PORT),
		"--workspace",
		workspace,
	);
	check(inst.code === 0, `pl service install: ${inst.out.slice(-800)}`);

	const plist = readFileSync(plistPath, "utf8");
	const launcher = join(
		prefix,
		"lib",
		"node_modules",
		"prismalens",
		"dist",
		"bin",
		"prismalens.js",
	);
	const program =
		/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]+)<\/string>/.exec(
			plist,
		)?.[1];
	check(
		program &&
			existsSync(program) &&
			realpathSync(program) === realpathSync(launcher),
		`the plist runs ${program}, not the launcher ${launcher}`,
	);
	check(!program.startsWith(launcherDir), "the plist runs a cached runtime");
	for (const value of [release.baseUrl, launcherDir])
		check(
			plist.includes(`<string>${value}</string>`),
			`the plist lacks ${value}:\n${plist}`,
		);
	const lint = run("plutil", ["-lint", plistPath]);
	check(lint.code === 0, `plutil -lint: ${lint.out}`);
	check(loaded(), `launchctl print ${target} finds no agent after the install`);
	ok(
		`the agent runs the launcher (${program}), carries the mirror and cache, and lints`,
	);

	check(
		(await health()) === stable,
		"the service does not run the stable runtime",
	);
	ok(`the service answers /health on ${PORT} with ${stable}`);

	const un = pl("service", "uninstall");
	check(un.code === 0, `pl service uninstall: ${un.out.slice(-400)}`);
	check(
		!existsSync(plistPath),
		"the plist is still on disk after the uninstall",
	);
	// bootout returns while launchd is still tearing the job down.
	for (let i = 0; i < 60 && loaded(); i++) await sleep(500);
	check(!loaded(), `${target} is still loaded after the uninstall`);
	for (let i = 0; i < 60 && (await listening()); i++) await sleep(500);
	check(
		!(await listening()),
		`port ${PORT} still accepts connections after the uninstall`,
	);
	ok("uninstalled: the agent, its plist and the listener are gone");
}

main()
	.catch((e) => {
		failed++;
		console.error(`[service] FAIL ${e?.message ?? e}`);
		console.error(run("launchctl", ["print", target]).out);
		const log = /<key>StandardOutPath<\/key>\s*<string>([^<]+)<\/string>/.exec(
			existsSync(plistPath) ? readFileSync(plistPath, "utf8") : "",
		)?.[1];
		if (log && existsSync(log))
			console.error(
				readFileSync(log, "utf8").split("\n").slice(-60).join("\n"),
			);
	})
	.finally(() => {
		if (failed) {
			pl("service", "uninstall");
			console.error(`[service] kept ${work}`);
		} else rmSync(work, { recursive: true, force: true });
		process.exit(failed ? 1 : 0);
	});
