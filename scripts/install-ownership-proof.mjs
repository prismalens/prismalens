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
import {
	basename,
	delimiter,
	dirname,
	extname,
	join,
	resolve,
} from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { windowsSpawnPlan } from "../apps/runtime/dist/src/cli/windows-spawn.js";
import {
	installOwnerEntry,
	isOlder,
	readWorkspaceLock,
	resolveWindowsPowerShell,
} from "../apps/runtime/dist/src/host/config/index.js";
import { checkUpgrade } from "./install/check-upgrade.mjs";
import {
	appCask,
	archiveName,
	formula,
	MAC_APP_ZIP,
	parseSums,
	scoopAppManifest,
	scoopManifest,
	WINDOWS_APP_ZIP,
} from "./install/package-manifests.mjs";
import { rootOf, treeOf } from "./lib/windows-process-tree.mjs";

const win = process.platform === "win32";
const mac = process.platform === "darwin";
const target = `${process.platform}-${process.arch}`;
const exec = promisify(execFile);
assert.equal(
	process.env.GITHUB_ACTIONS,
	"true",
	"This proof installs and removes packages on a disposable GitHub runner",
);
const proofToken = process.env.PRISMALENS_PROOF_GITHUB_TOKEN;
assert.ok(
	proofToken,
	"Use the workflow's read-only token for live GitHub release discovery",
);
const preload = new URL("./lib/install-proof-github.mjs", import.meta.url).href;
const [releaseArg, launcherArg, zipArg, nightlyVersion, priorVersion] =
	process.argv.slice(2);
assert.ok(
	releaseArg && launcherArg && zipArg && nightlyVersion && priorVersion,
	"Pass the release directory, npm launcher tarball, portable ZIP, nightly version and prior stable version",
);
const release = resolve(releaseArg);
const launcher = resolve(launcherArg);
const zip = resolve(zipArg);
const { version } = JSON.parse(
	readFileSync("apps/runtime/package.json", "utf8"),
);
const scratch = mkdtempSync(
	join(process.env.RUNNER_TEMP ?? tmpdir(), "pl-owners-"),
);
const hash = async (path) => {
	const digest = createHash("sha256");
	for await (const chunk of createReadStream(path)) digest.update(chunk);
	return digest.digest("hex");
};
const sources = new Map();
const sumsByVersion = new Map();
for (const build of [version, nightlyVersion, priorVersion]) {
	const archive = archiveName(build, target);
	const archivePath = join(release, `v${build}`, archive);
	let sums = `${await hash(archivePath)}  ${archive}\n`;
	if ((win || mac) && build !== priorVersion) {
		const appZip =
			build === version ? zip : join(dirname(zip), "nightly-portable.zip");
		const name = win ? WINDOWS_APP_ZIP : MAC_APP_ZIP;
		sums += `${await hash(appZip)}  ${name}\n`;
		sources.set(`/v${build}/${name}`, appZip);
	}
	const sumsPath = join(release, `v${build}`, "SHA256SUMS");
	writeFileSync(sumsPath, sums);
	sumsByVersion.set(build, parseSums(sums));
	sources.set(`/v${build}/${archive}`, archivePath);
	sources.set(`/v${build}/SHA256SUMS`, sumsPath);
}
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
				!["DO_NOT_TRACK", "NODE_ENV", "ELECTRON_RUN_AS_NODE"].includes(key) &&
				key.toLowerCase() !== "psmodulepath",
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
const bucket = "pl-ownership";
const packageName = (build) =>
	build === nightlyVersion ? "prismalens-nightly" : "prismalens";
const appPackage = (build) =>
	build === version
		? "prismalens-app"
		: win
			? "prismalens-app-nightly"
			: "prismalens-app@nightly";
const npmEnv = {
	PRISMALENS_INSTALL_DIR: join(scratch, "npm-runtime"),
	PRISMALENS_RELEASE_BASE_URL: pathToFileURL(release).href,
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
		join(dir, "home.json"),
		JSON.stringify({
			format: 1,
			instanceId: randomUUID(),
			port,
			createdBy: "install-ownership-proof",
			createdAt: new Date().toISOString(),
		}),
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
		const running = exec(plan.command, plan.args, opts);
		running.child.stdin.end();
		const { stdout, stderr } = await running;
		return stdout + stderr;
	} catch (err) {
		throw new Error(
			`${basename(command)} ${args.join(" ")} failed: ${err.stdout || ""}${err.stderr || ""}\n${err.message}`,
			{ cause: err },
		);
	}
}

const powershell = (file, args = [], childEnv = env) =>
	run(
		ps,
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			file,
			...args,
		],
		childEnv,
	);

const scoop = (args) =>
	run("pwsh.exe", [
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy",
		"Bypass",
		"-File",
		scoopShim,
		...args,
	]);

async function prepareStore() {
	const tapDir = win
		? join(scratch, "bucket")
		: await (async () => {
				await run(brew, ["tap-new", "--no-git", tap]);
				return (await run(brew, ["--repository", tap])).trim();
			})();
	const entries = join(tapDir, win ? "bucket" : "Formula");
	mkdirSync(entries, { recursive: true });
	for (const build of [version, nightlyVersion]) {
		const input = {
			version: build,
			sums: sumsByVersion.get(build),
			baseUrl: `${mirror}/v${build}`,
			allowMissing: true,
		};
		writeFileSync(
			join(entries, `${packageName(build)}.${win ? "json" : "rb"}`),
			win ? scoopManifest(input) : formula(input),
		);
		if (win)
			writeFileSync(
				join(entries, `${appPackage(build)}.json`),
				scoopAppManifest(input),
			);
		if (mac) {
			const casks = join(tapDir, "Casks");
			mkdirSync(casks, { recursive: true });
			writeFileSync(join(casks, `${appPackage(build)}.rb`), appCask(input));
		}
	}
	if (win) {
		assert.ok(
			existsSync(scoopShim),
			"Install Scoop before starting the Windows matrix",
		);
		await run("git", ["-C", tapDir, "init", "-b", "main"]);
		await run("git", ["-C", tapDir, "add", "bucket"]);
		await run("git", [
			"-C",
			tapDir,
			"-c",
			"user.name=Install Proof",
			"-c",
			"user.email=proof@example.invalid",
			"commit",
			"-m",
			"Add generated manifests",
		]);
		await scoop(["bucket", "add", bucket, pathToFileURL(tapDir).href]);
	}
}

const installStore = (build, skipLink = false) =>
	win
		? scoop(["install", `${bucket}/${packageName(build)}`])
		: run(brew, [
				"install",
				...(skipLink ? ["--skip-link"] : []),
				`${tap}/${packageName(build)}`,
			]);

const uninstallStore = (build) =>
	win
		? scoop(["uninstall", packageName(build)])
		: run(brew, ["uninstall", `${tap}/${packageName(build)}`]);

async function storeShim() {
	return win
		? join(scoopRoot, "shims", shim)
		: join((await run(brew, ["--prefix"])).trim(), "bin", shim);
}

async function installScript(dir, childEnv, build) {
	const owner = "installer";
	mkdirSync(dir, { recursive: true });
	const bin = join(dir, "bin");
	const installerEnv = {
		...childEnv,
		PRISMALENS_INSTALL_DIR: join(dir, "data"),
		PRISMALENS_INSTALL_BIN_DIR: bin,
		PRISMALENS_NO_MODIFY_PATH: "1",
		PRISMALENS_RELEASE_BASE_URL: mirror,
	};
	if (win)
		await powershell(
			resolve("scripts/install/install.ps1"),
			["-Version", build, "-NoDesktop"],
			installerEnv,
		);
	else
		await run(
			"sh",
			[
				resolve("scripts/install/install.sh"),
				"--version",
				build,
				"--no-desktop",
			],
			installerEnv,
		);
	const receipt = readFileSync(join(dir, "data", "receipt"), "utf8");
	assert.ok(
		receipt.split(/\r?\n/).includes(`version=${build}`),
		"installer receipt names the built version",
	);
	return {
		owner,
		pl: join(bin, shim),
		version: build,
		extraEnv: { PRISMALENS_INSTALL_DIR: join(dir, "data") },
	};
}

async function install(kind, dir, childEnv) {
	const owner = kind === "store-nightly" ? storeOwner : kind;
	mkdirSync(dir, { recursive: true });
	switch (owner) {
		case "npm": {
			await run(win ? process.execPath : "npm", [
				...(win
					? [
							join(
								dirname(process.execPath),
								"node_modules",
								"npm",
								"bin",
								"npm-cli.js",
							),
						]
					: []),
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
				version,
				extraEnv: npmEnv,
			};
		}
		case "installer":
			return installScript(dir, childEnv, version);
		case "homebrew":
		case "scoop": {
			const build = kind === "store-nightly" ? nightlyVersion : version;
			await installStore(build);
			return { owner, version: build, pl: await storeShim(), extraEnv: {} };
		}
		case "portable": {
			if (win) await run(tar, ["-xf", zip, "-C", dir]);
			else await run("unzip", ["-q", zip, "-d", dir]);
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
			return { owner, version, app, extraEnv: {} };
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
	const from = Date.now();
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
	let exitedAt;
	let finished;
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (d) => {
			log = (log + d).slice(-8_000);
		});
	const exited = new Promise((ok) => {
		child.once("exit", (code, signal) => {
			exit = { code, signal };
			exitedAt = Date.now();
			ok(exit);
		});
	});
	child.once("error", (err) => {
		log += err.message;
	});
	child.once("close", (code, signal) => {
		finished = { code, signal };
	});
	return {
		child,
		from,
		exited,
		exit: () => finished,
		processExit: () => exit,
		exitedAt: () => exitedAt,
		log: () => log,
	};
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

/** Every live process, as Windows lists it. */
async function windowsProcesses() {
	const out = await run(ps, [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		"Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,@{n='Created';e={if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }}} | ConvertTo-Json -Compress",
	]);
	return JSON.parse(out.slice(out.indexOf("[")));
}

async function stop({ child, from, exited, processExit, exitedAt }) {
	if (child.pid) {
		// A launcher that has exited can leave children behind on Windows.
		if (win)
			await stopWindowsTree(child.pid, {
				from,
				running: () => !processExit(),
				until: exitedAt,
			});
		else if (!processExit()) process.kill(-child.pid, "SIGKILL");
		await exited;
	}
	child.stdout.destroy();
	child.stderr.destroy();
}

/**
 * Ends `pid`'s tree as the proof launched it, children left behind included, and nothing
 * that only reuses one of its pids (#1401). Stopped means none of them is left.
 */
async function stopWindowsTree(pid, launched) {
	const first = await windowsProcesses();
	const root = rootOf(first, pid, {
		from: launched.from,
		running: launched.running(),
		until: launched.until(),
	});
	const known = [root];
	const holders = new Map();
	let left = treeOf(first, known, holders);
	const deadline = Date.now() + 30_000;
	let refusals = "";
	while (left.length > 0 && Date.now() < deadline) {
		// Each process is checked again by pid and creation time just before it is ended.
		const targets = left
			.toReversed()
			.map((p) => `${p.ProcessId}:${p.Created}`)
			.join(",");
		// A refused or already-gone process is not a failure here; the listing after decides.
		refusals = await run(ps, [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			`foreach ($t in '${targets}'.Split(',')) { $id, $created = $t.Split(':'); $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id"; if ($p -and ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -eq [long]$created) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue -ErrorVariable +refused } }; $refused | ForEach-Object { $_.Exception.Message }; exit 0`,
		]);
		known.push(
			...left.filter(
				(p) =>
					!known.some(
						(q) => q.ProcessId === p.ProcessId && q.Created === p.Created,
					),
			),
		);
		await delay(500);
		left = treeOf(await windowsProcesses(), known, holders);
	}
	if (left.length > 0)
		throw new Error(
			`processes outlived Stop-Process: ${left.map((p) => `${p.ProcessId} ${p.Name} ${p.CommandLine ?? ""}`).join("; ")}\n${refusals}`,
		);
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
		...npmEnv,
		...childEnv,
		PATH: [...clis.map((copy) => dirname(copy.pl)), path].join(delimiter),
	};
	const winner = clis[0].pl;
	const executableExtensions = (childEnv.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
		.toUpperCase()
		.split(";");
	const resolved = (await shellResolve(winner, shellEnv))
		.trim()
		.split(/\r?\n/)
		.find(
			(candidate) =>
				!win || executableExtensions.includes(extname(candidate).toUpperCase()),
		);
	assert.ok(resolved, "the shell found an executable pl shim");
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
			const result = await observe(
				challenger,
				"second CLI refusing the held workspace",
				challenger.exit,
			);
			assert.deepEqual(
				result,
				{ code: 1, signal: null },
				"a second CLI exits 1 in the held workspace, not by a signal",
			);
			assert.match(challenger.log(), /using this workspace/i);
			assert.doesNotMatch(challenger.log(), /is ready at/);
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
			if (copy.app) continue;
			const checkEnv = {
				...shellEnv,
				...copy.extraEnv,
				PRISMALENS_UPDATE_CHANNEL: channel,
			};
			// The archive mirror supplies installed bytes. Update discovery goes to public GitHub.
			const doctor = await run(copy.pl, ["doctor"], checkEnv);
			assert.ok(
				doctor.includes(
					`PrismaLens ${copy.version} (${installOwnerEntry(copy.owner).label})`,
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
					`pl on PATH: ${winner} (${installOwnerEntry(clis[0].owner).label}, ${clis[0].version})`,
				),
				doctor,
			);
			assert.ok(doctor.includes(`This copy follows ${effective}.`), doctor);
			if (clis[1])
				assert.ok(
					doctor.includes(
						`Other copies: ${clis[1].pl} (${installOwnerEntry(clis[1].owner).label}, ${clis[1].version})`,
					),
					doctor,
				);
			const updateEnv = {
				...checkEnv,
				NODE_OPTIONS: [checkEnv.NODE_OPTIONS, `--import=${preload}`]
					.filter(Boolean)
					.join(" "),
				PRISMALENS_PROOF_GITHUB_TOKEN: proofToken,
				PRISMALENS_PROOF_GITHUB_PRELOAD: "1",
			};
			delete updateEnv.PRISMALENS_RELEASE_BASE_URL;
			const update = await checkUpgrade(
				() => run(copy.pl, ["upgrade", "--check"], updateEnv),
				() => delay(2_000),
			);
			assert.match(
				update,
				new RegExp(
					`newest ${effective} release|available on the ${effective} channel|stable .* is older`,
				),
			);
			checks.push(`${copy.owner} ${effective} checked`);
		}
		console.log(
			`REAL ${first.owner} ${first.version} -> ${second.owner} ${second.version} / ${channel}: workspace=${active.installOwner} pl=${clis[0].owner}; ${checks.join(", ")}`,
		);
	}
}

async function verifyScriptSwitch() {
	assert.ok(
		isOlder(priorVersion, nightlyVersion) && isOlder(nightlyVersion, version),
		"installer switches must advance in release order",
	);
	const dir = join(scratch, "installer-switch");
	const workspace = await workspaceAt(join(dir, "ws"));
	const childEnv = { ...env, PRISMALENS_HOME: workspace };
	for (const build of [priorVersion, nightlyVersion, version]) {
		const copy = await installScript(dir, childEnv, build);
		const runEnv = {
			...childEnv,
			...copy.extraEnv,
			PATH: [dirname(copy.pl), env.PATH ?? env.Path].join(delimiter),
		};
		assert.equal((await run(copy.pl, ["--version"], runEnv)).trim(), build);
		const channel = build === nightlyVersion ? "nightly" : "stable";
		const doctor = await run(copy.pl, ["doctor"], runEnv);
		assert.ok(doctor.includes(`This copy follows ${channel}.`), doctor);
		console.log(
			`REAL install script activated ${build} through the same pl shim`,
		);
	}
}

async function verifyStoreSwitch() {
	await installStore(version);
	let hasNightly = false;
	try {
		const pl = await storeShim();
		assert.equal((await run(pl, ["--version"])).trim(), version);
		await installStore(nightlyVersion, !win);
		hasNightly = true;
		for (const [from, to] of [
			[version, nightlyVersion],
			[nightlyVersion, version],
		]) {
			if (win) await scoop(["reset", packageName(to)]);
			else {
				await run(brew, ["unlink", packageName(from)]);
				await run(brew, ["link", packageName(to)]);
			}
			assert.equal((await run(pl, ["--version"])).trim(), to);
			console.log(
				`REAL ${storeOwner} switched the active pl from ${from} to ${to}`,
			);
		}
	} finally {
		if (hasNightly) await uninstallStore(nightlyVersion);
		await uninstallStore(version);
	}
}

async function verifyStoreApp(build) {
	const name = appPackage(build);
	const install = win
		? () => scoop(["install", `${bucket}/${name}`])
		: () => run(brew, ["install", "--cask", `${tap}/${name}`]);
	const uninstall = win
		? () => scoop(["uninstall", name])
		: () => run(brew, ["uninstall", "--cask", `${tap}/${name}`]);
	await install();
	try {
		const app = win
			? join(scoopRoot, "apps", name, "current", "PrismaLens.exe")
			: join(
					"/Applications",
					build === version ? "PrismaLens.app" : "PrismaLens Nightly.app",
					"Contents",
					"MacOS",
					"PrismaLens",
				);
		assert.ok(existsSync(app), `${name} installed its executable at ${app}`);
		console.log(
			`REAL ${storeOwner} installed the desktop package ${name} for ${build}`,
		);
	} finally {
		await uninstall();
	}
}

const start = performance.now();
let pairs = 0;
let storeReady = false;
try {
	await prepareStore();
	storeReady = true;
	const owners = ["npm", "installer", "portable", storeOwner, "store-nightly"];
	for (const firstOwner of owners) {
		for (const secondOwner of owners.filter(
			(owner) =>
				owner !== firstOwner &&
				!(
					[owner, firstOwner].includes(storeOwner) &&
					[owner, firstOwner].includes("store-nightly")
				),
		)) {
			console.log(`Installing ${firstOwner} then ${secondOwner}`);
			const dir = join(scratch, `${firstOwner}-${secondOwner}`);
			const workspace = await workspaceAt(join(dir, "ws"));
			const profile = join(dir, "profile");
			mkdirSync(profile, { recursive: true });
			writeFileSync(join(profile, "move-to-applications-declined"), "");
			const childEnv = {
				...env,
				PRISMALENS_HOME: workspace,
				PRISMALENS_HOST: "127.0.0.1",
				XDG_DATA_HOME: join(dir, "xdg"),
				PL_PROOF_PROFILE: profile,
			};
			const first = await install(firstOwner, join(dir, "first"), childEnv);
			const running = launch(first, childEnv);
			let managerInstalled = first.owner === storeOwner ? first.version : null;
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
				assert.equal(active.installOwner, first.owner);
				const second = await install(
					secondOwner,
					join(dir, "second"),
					childEnv,
				);
				if (second.owner === storeOwner) managerInstalled = second.version;
				await verifyPair(first, second, childEnv, workspace, active);
				pairs++;
			} finally {
				await stop(running);
				if (managerInstalled) await uninstallStore(managerInstalled);
				rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
			}
		}
	}
	assert.equal(pairs, 18);
	await verifyStoreSwitch();
	await verifyScriptSwitch();
	if (win || mac) {
		await verifyStoreApp(version);
		await verifyStoreApp(nightlyVersion);
	}
} finally {
	const seconds = Math.ceil((performance.now() - start) / 1000);
	const result = `Install ownership (${target}): ${pairs}/18 ordered pairs in ${seconds}s`;
	console.log(result);
	if (process.env.GITHUB_STEP_SUMMARY)
		writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${result}\n`, {
			flag: "a",
		});
	try {
		if (storeReady) {
			if (win) await scoop(["bucket", "rm", bucket]);
			else await run(brew, ["untap", tap]);
		}
	} finally {
		await new Promise((ok) => server.close(ok));
		rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
	}
}
