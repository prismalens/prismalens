// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
	installOwnerEntry,
	readWorkspaceLock,
	resolveWindowsPowerShell,
} from "../packages/@prismalens/config/dist/index.js";
import { windowsSpawnPlan } from "../packages/cli/dist/src/cli/windows-spawn.js";
import { checkUpdate } from "../packages/desktop/dist/updates.js";
import {
	archiveName,
	formula,
	parseSums,
	scoopManifest,
} from "./install/package-manifests.mjs";

const win = process.platform === "win32";
const mac = process.platform === "darwin";
const target = `${process.platform}-${process.arch}`;
const exec = promisify(execFile);
assert.equal(
	process.env.GITHUB_ACTIONS,
	"true",
	"This proof installs and removes packages on a disposable GitHub runner",
);
const [releaseArg, launcherArg, zipArg] = process.argv.slice(2);
assert.ok(
	releaseArg && launcherArg && zipArg,
	"Pass the release directory, npm launcher tarball and portable ZIP",
);
const release = resolve(releaseArg);
const launcher = resolve(launcherArg);
const zip = resolve(zipArg);
const { version } = JSON.parse(
	readFileSync("packages/cli/package.json", "utf8"),
);
const tag = `v${version}`;
const scratch = mkdtempSync(
	join(process.env.RUNNER_TEMP ?? tmpdir(), "pl-owners-"),
);
const archive = archiveName(version, target);
const hash = async (path) => {
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(path)) digest.update(chunk);
	return digest.digest("hex");
};
const archivePath = join(release, tag, archive);
const sumsText = `${await hash(archivePath)}  ${archive}\n`;
const sumsPath = join(release, tag, "SHA256SUMS");
writeFileSync(sumsPath, sumsText);
const sums = parseSums(sumsText);
const sources = new Map([
	[`/${tag}/${archive}`, archivePath],
	[`/${tag}/SHA256SUMS`, sumsPath],
]);
const server = createServer((req, res) => {
	const path = sources.get(req.url);
	if (!path) return res.writeHead(404).end();
	res.writeHead(200, { "content-length": statSync(path).size });
	if (req.method === "HEAD") return res.end();
	createReadStream(path).pipe(res);
});
await new Promise((ok, fail) => {
	server.once("error", fail);
	server.listen(0, "127.0.0.1", ok);
});
const mirror = `http://127.0.0.1:${server.address().port}`;
const env = {
	...Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) =>
				!key.startsWith("PRISMALENS_") &&
				!["DO_NOT_TRACK", "NODE_ENV", "ELECTRON_RUN_AS_NODE"].includes(key),
		),
	),
	NO_COLOR: "1",
	PRISMALENS_TELEMETRY: "off",
	HOMEBREW_NO_AUTO_UPDATE: "1",
	HOMEBREW_NO_INSTALL_CLEANUP: "1",
};
const ps = win ? resolveWindowsPowerShell() : null;
const shim = win ? "pl.cmd" : "pl";
const tar = win
	? join(env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
	: "tar";
const brew =
	!win && existsSync("/home/linuxbrew/.linuxbrew/bin/brew")
		? "/home/linuxbrew/.linuxbrew/bin/brew"
		: "brew";
const tap = "local/prismalens-ownership";
const scoopRoot = env.SCOOP ?? join(env.USERPROFILE ?? "", "scoop");
const scoopShim = join(scoopRoot, "shims", "scoop.ps1");
const storeOwner = win ? "scoop" : "homebrew";
const managerRows = {
	version,
	sums,
	baseUrl: `${mirror}/${tag}`,
	allowMissing: true,
};

async function workspaceAt(dir) {
	const port = await new Promise((ok, fail) => {
		const probe = createTcpServer();
		probe.once("error", fail);
		probe.listen(0, "127.0.0.1", () => {
			const { port } = probe.address();
			probe.close((err) => (err ? fail(err) : ok(port)));
		});
	});
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "instance.json"),
		JSON.stringify({ instanceId: randomUUID(), port }),
	);
	return dir;
}

async function run(command, args, childEnv = env) {
	const plan = windowsSpawnPlan(command, args);
	const opts = {
		...plan.options,
		env: childEnv,
		windowsHide: true,
		timeout: 180_000,
	};
	try {
		const { stdout, stderr } = await exec(plan.command, plan.args, opts);
		return stdout + stderr;
	} catch (err) {
		throw new Error(
			`${basename(command)} ${args[0] ?? ""} failed: ${err.stdout ?? ""}${err.stderr ?? err.message}`,
			{ cause: err },
		);
	}
}

const powershell = (file, args = [], childEnv = env) =>
	run(
		ps,
		["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
		childEnv,
	);

let formulaName;
async function prepareStore() {
	if (win) {
		assert.ok(
			existsSync(scoopShim),
			"Install Scoop before starting the Windows matrix",
		);
		const manifest = join(scratch, "prismalens.json");
		writeFileSync(manifest, scoopManifest(managerRows));
		return manifest;
	}
	await run(brew, ["tap-new", "--no-git", tap]);
	const tapDir = (await run(brew, ["--repository", tap])).trim();
	const formulaDir = join(tapDir, "Formula");
	mkdirSync(formulaDir, { recursive: true });
	writeFileSync(join(formulaDir, "prismalens.rb"), formula(managerRows));
	return `${tap}/prismalens`;
}

async function install(owner, dir, childEnv) {
	mkdirSync(dir, { recursive: true });
	switch (owner) {
		case "npm": {
			await run(win ? "npm.cmd" : "npm", [
				"install",
				"--global",
				"--prefix",
				dir,
				launcher,
				"--no-audit",
				"--no-fund",
			]);
			return {
				owner,
				pl: win ? join(dir, shim) : join(dir, "bin", shim),
				extraEnv: {
					PRISMALENS_LAUNCHER_DIR: join(scratch, "npm-runtime"),
					PRISMALENS_RELEASE_BASE_URL: pathToFileURL(release).href,
				},
			};
		}
		case "installer": {
			const bin = join(dir, "bin");
			const installerEnv = {
				...childEnv,
				PRISMALENS_HOME: join(dir, "data"),
				PRISMALENS_INSTALL_BIN_DIR: bin,
				PRISMALENS_NO_MODIFY_PATH: "1",
				PRISMALENS_RELEASE_BASE_URL: mirror,
			};
			if (win)
				await powershell(
					resolve("scripts/install/install.ps1"),
					["-Version", version, "-NoDesktop"],
					installerEnv,
				);
			else
				await run(
					"sh",
					[
						resolve("scripts/install/install.sh"),
						"--version",
						version,
						"--no-desktop",
					],
					installerEnv,
				);
			const receipt = readFileSync(join(dir, "data", "receipt"), "utf8");
			assert.ok(
				receipt.split(/\r?\n/).includes(`version=${version}`),
				"installer receipt names the built version",
			);
			return {
				owner,
				pl: join(bin, shim),
				extraEnv: { PRISMALENS_HOME: join(dir, "data") },
			};
		}
		case "homebrew": {
			await run(brew, ["install", formulaName]);
			const prefix = (await run(brew, ["--prefix"])).trim();
			return { owner, pl: join(prefix, "bin", shim), extraEnv: {} };
		}
		case "scoop":
			await powershell(scoopShim, ["install", formulaName]);
			return { owner, pl: join(scoopRoot, "shims", "pl.exe"), extraEnv: {} };
		case "portable": {
			await run(tar, ["-xf", zip, "-C", dir]);
			const app = win
				? join(dir, "win-unpacked", "PrismaLens.exe")
				: mac
					? join(
							dir,
							"mac-arm64",
							"PrismaLens.app",
							"Contents",
							"MacOS",
							"PrismaLens",
						)
					: join(dir, "linux-unpacked", "prismalens");
			assert.ok(existsSync(app), `portable executable missing: ${app}`);
			return { owner, app, extraEnv: {} };
		}
		default:
			throw new Error(`No installer for ${owner}`);
	}
}

function launch(copy, childEnv, smoke = "") {
	const args = copy.app
		? [
				`--user-data-dir=${childEnv.PL_PROOF_PROFILE}`,
				...(!win && !mac ? ["--no-sandbox"] : []),
			]
		: ["up", "--no-open"];
	const plan = windowsSpawnPlan(copy.app ?? copy.pl, args);
	const child = spawn(plan.command, plan.args, {
		...plan.options,
		env: {
			...childEnv,
			...copy.extraEnv,
			PRISMALENS_UPDATE_CHECK: "off",
			...(smoke ? { PRISMALENS_DESKTOP_SMOKE: smoke } : {}),
		},
		detached: !win,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let log = "";
	let exit;
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (d) => {
			log = (log + d).slice(-8_000);
		});
	const done = new Promise((ok) => {
		child.once("error", (err) => {
			log += err.message;
		});
		child.once("close", (code, signal) => {
			exit = { code, signal };
			ok(exit);
		});
	});
	return { child, done, exit: () => exit, log: () => log };
}

async function observe(process, description, check) {
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		const result = await check();
		if (result) return result;
		assert.ok(!process.exit(), `${description} exited: ${process.log()}`);
		await delay(250);
	}
	throw new Error(`${description} did not become ready: ${process.log()}`);
}

async function stop({ child, done, exit }) {
	if (exit() || !child.pid) return;
	if (win)
		await run("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]).catch(
			(err) => {
				if (!exit()) throw err;
			},
		);
	else process.kill(-child.pid, "SIGTERM");
	await done;
}

function shellResolve(path, childEnv) {
	return win
		? run(
				"where.exe",
				[basename(path, ".exe").replace(/\.cmd$/i, "")],
				childEnv,
			)
		: run("sh", ["-c", "command -v pl"], childEnv);
}

async function verifyPair(first, second, childEnv, workspace, active) {
	// The first installed command is first in the test shell. The portable ZIP adds no command.
	const clis = [first, second].filter((copy) => copy.pl);
	const path = childEnv.PATH ?? childEnv.Path;
	const shellEnv = {
		...childEnv,
		PATH: [...clis.map((copy) => dirname(copy.pl)), path].join(delimiter),
	};
	const winner = clis[0].pl;
	const [resolved] = (await shellResolve(winner, shellEnv))
		.trim()
		.split(/\r?\n/);
	assert.equal(
		realpathSync(resolved),
		realpathSync(winner),
		"the shell resolves the first CLI shim",
	);
	const challenger = launch(
		second,
		shellEnv,
		second.app ? join(workspace, "attached.png") : "",
	);
	try {
		if (second.app) {
			await observe(
				challenger,
				"portable copy attaching to the CLI workspace",
				() => existsSync(join(workspace, "attached.png")),
			);
		} else {
			const result = await challenger.done;
			assert.notEqual(
				result.code,
				0,
				"a second CLI cannot start in the held workspace",
			);
			assert.match(challenger.log(), /using this workspace/i);
		}
		assert.deepEqual(
			readWorkspaceLock(workspace),
			active,
			"the second copy left the running lock intact",
		);
	} finally {
		await stop(challenger);
	}
	for (const channel of ["stable", "nightly"]) {
		const checks = [];
		for (const copy of [first, second]) {
			const effective =
				channel === "nightly" && installOwnerEntry(copy.owner).nightly
					? "stable"
					: channel;
			if (copy.app) {
				const result = await checkUpdate({
					current: version,
					channel: effective,
					owner: copy.owner,
				});
				assert.notEqual(
					result.kind,
					"failed",
					`portable ${effective} could not query GitHub`,
				);
				if (result.kind === "found")
					assert.equal(result.update.channel, effective);
				checks.push(`${copy.owner} ${effective} ${result.kind}`);
				continue;
			}
			const checkEnv = {
				...shellEnv,
				...copy.extraEnv,
				PRISMALENS_UPDATE_CHANNEL: channel,
			};
			// The archive mirror supplies installed bytes. Update discovery goes to public GitHub.
			const doctor = await run(copy.pl, ["doctor"], checkEnv);
			assert.ok(
				doctor.includes(
					`PrismaLens ${version} (${installOwnerEntry(copy.owner).label})`,
				),
				doctor,
			);
			assert.ok(
				doctor.includes(
					`Workspace running from ${installOwnerEntry(first.owner).label}.`,
				),
				doctor,
			);
			assert.ok(
				doctor.includes(
					`pl on PATH: ${winner} (${installOwnerEntry(clis[0].owner).label}, ${version})`,
				),
				doctor,
			);
			assert.ok(doctor.includes(`This copy follows ${effective}.`), doctor);
			if (clis[1])
				assert.ok(
					doctor.includes(
						`Other copies: ${clis[1].pl} (${installOwnerEntry(clis[1].owner).label}, ${version})`,
					),
					doctor,
				);
			const updateEnv = { ...checkEnv };
			delete updateEnv.PRISMALENS_RELEASE_BASE_URL;
			const update = await run(copy.pl, ["upgrade", "--check"], updateEnv);
			assert.match(
				update,
				new RegExp(
					`newest ${effective} release|available on the ${effective} channel`,
				),
			);
			checks.push(`${copy.owner} ${effective} checked`);
		}
		console.log(
			`REAL ${first.owner} -> ${second.owner} / ${channel}: workspace=${active.installOwner} pl=${clis[0].owner}; ${checks.join(", ")}`,
		);
	}
}

const start = performance.now();
let pairs = 0;
try {
	formulaName = await prepareStore();
	const owners = ["npm", "installer", "portable", storeOwner];
	for (const firstOwner of owners) {
		for (const secondOwner of owners.filter((owner) => owner !== firstOwner)) {
			const dir = join(scratch, `${firstOwner}-${secondOwner}`);
			const workspace = await workspaceAt(join(dir, "ws"));
			const profile = join(dir, "profile");
			mkdirSync(profile, { recursive: true });
			writeFileSync(join(profile, "move-to-applications-declined"), "");
			const childEnv = {
				...env,
				PRISMALENS_WORKSPACE_DIR: workspace,
				PRISMALENS_HOST: "127.0.0.1",
				XDG_DATA_HOME: join(dir, "xdg"),
				PL_PROOF_PROFILE: profile,
			};
			const first = await install(firstOwner, join(dir, "first"), childEnv);
			const running = launch(first, childEnv);
			let managerInstalled = firstOwner === storeOwner;
			try {
				const active = await observe(
					running,
					`${firstOwner} workspace`,
					async () => {
						const lock = readWorkspaceLock(workspace);
						if (!lock) return null;
						const ready = await fetch(`http://127.0.0.1:${lock.port}/health`, {
							signal: AbortSignal.timeout(1_000),
						}).catch(() => null);
						return ready?.ok ? lock : null;
					},
				);
				assert.equal(active.installOwner, firstOwner);
				const second = await install(
					secondOwner,
					join(dir, "second"),
					childEnv,
				);
				managerInstalled ||= secondOwner === storeOwner;
				await verifyPair(first, second, childEnv, workspace, active);
				pairs++;
			} finally {
				await stop(running);
				if (managerInstalled) {
					if (win) await powershell(scoopShim, ["uninstall", "prismalens"]);
					else await run(brew, ["uninstall", formulaName]);
				}
				rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
			}
		}
	}
	assert.equal(pairs, 12);
} finally {
	const seconds = Math.ceil((performance.now() - start) / 1000);
	const result = `Install ownership (${target}): ${pairs}/12 ordered pairs in ${seconds}s`;
	console.log(result);
	if (process.env.GITHUB_STEP_SUMMARY)
		writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${result}\n`, {
			flag: "a",
		});
	if (!win && formulaName) await run(brew, ["untap", tap]);
	await new Promise((ok) => server.close(ok));
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
}
