// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	createReadStream,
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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { generateUpdateSigningKeypair } from "builder-util";
import { verifyManifestSignatures } from "builder-util-runtime";
import { buildSync } from "esbuild";
import { parse } from "yaml";
import { installFakeAgent } from "../../../scripts/fakes/fake-acp-agent.mjs";
import { restartResumes } from "../../../scripts/journeys/restart-resumes.mjs";
import { requireDisposableWindowsRunner } from "../../../scripts/lib/desktop-control.mjs";
import { resolveWindowsPowerShell } from "../../runtime/src/host/config/utils/windows-powershell.ts";
import { unpackedApp } from "./unpacked-app.mjs";

requireDisposableWindowsRunner();

const desktop = fileURLToPath(new URL("../", import.meta.url));
const packageFile = join(desktop, "package.json");
const original = readFileSync(packageFile, "utf8");
const temporary = mkdtempSync(join(tmpdir(), "prismalens-update-"));
const workspace = join(temporary, "workspace");
const control = join(workspace, "update-smoke.json");
const pointer = join(temporary, "update-smoke-control.txt");
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const target = windows || mac ? "native" : "appimage";
const extension = windows ? ".exe" : mac ? ".dmg" : ".AppImage";
const verifyReleaseSigning = process.env.VERIFY_RELEASE_SIGNING === "true";
const signingKey = process.env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
delete process.env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
const versions = ["1.0.0", "1.1.0-nightly.20261207.1", "1.1.0", "1.1.1"];
const published = new Map();
let safeToRemoveWorkspace = true;
const server = createServer((request, response) => {
	const { pathname } = new URL(request.url ?? "/", "http://localhost");
	const name = basename(decodeURIComponent(pathname));
	const file = published.get(name);
	console.log(`feed ${request.method} ${name}: ${file ? 200 : 404}`);
	if (!file) {
		response.writeHead(404).end();
		return;
	}
	response.writeHead(200, { "Content-Length": statSync(file).size });
	if (request.method === "HEAD") response.end();
	else createReadStream(file).pipe(response);
});

function build(version, env) {
	const alpha = !verifyReleaseSigning && version === versions[0];
	const cwd = alpha
		? resolve(desktop, "../../.alpha/packages/desktop")
		: desktop;
	const manifestPath = join(cwd, "package.json");
	const pkg = JSON.parse(alpha ? readFileSync(manifestPath, "utf8") : original);
	const node = (...args) =>
		execFileSync(process.execPath, ["scripts/build-app.mjs", ...args], {
			cwd,
			stdio: "inherit",
			env,
		});
	if (alpha) {
		assert.equal(pkg.dependencies["electron-updater"], "7.0.0-alpha.16");
		assert.equal(pkg.devDependencies["electron-builder"], "27.0.0-alpha.17");
		cpSync(join(desktop, "resources"), join(cwd, "resources"), {
			recursive: true,
		});
		if (mac) {
			pkg.main = "dist/alpha-dmg.mjs";
			copyFileSync(join(desktop, "scripts/alpha-dmg.mjs"), join(cwd, pkg.main));
			// Bundled, so the frozen checkout needs none of the current workspace packages
			// (a later import of one it predates, such as config/held-files, would stop it loading).
			buildSync({
				entryPoints: [join(desktop, "src/dmg-update.ts")],
				outfile: join(cwd, "dist/dmg-update.js"),
				bundle: true,
				platform: "node",
				format: "esm",
				logLevel: "warning",
			});
		}
	}
	pkg.version = version;
	const resources = (alpha ? pkg.build.fileOptions : pkg.build).extraResources;
	resources.push({
		from: pointer,
		to: "update-smoke-control.txt",
	});
	writeFileSync(manifestPath, JSON.stringify(pkg, null, "\t"));
	const out = join(temporary, version);
	if (alpha && windows) node("dir");
	else if (alpha) mkdirSync(join(cwd, "release"), { recursive: true });
	const nightly = version.includes("-nightly.");
	node(target, "--channel", nightly ? "nightly" : "release", "--out", out);
	const manifest = `${nightly ? "nightly" : "latest"}${windows ? "" : mac ? "-mac" : "-linux"}.yml`;
	const info = parse(readFileSync(join(out, manifest), "utf8"));
	const folder = windows
		? "win-unpacked/resources"
		: mac
			? "mac-arm64/PrismaLens.app/Contents/Resources"
			: "linux-unpacked/resources";
	const config = parse(
		readFileSync(join(cwd, "release", folder, "app-update.yml"), "utf8"),
	);
	const keys = alpha
		? [config.updateManifestPublicKey].flat()
		: config.updateManifestPublicKeys;
	assert.equal(verifyManifestSignatures(info, keys).ok, true);
	assert.equal(info.version, version);
	const name = readdirSync(out).find((file) => file.endsWith(extension));
	const artifact = info.files.find((file) => file.url === name);
	assert.equal(artifact.size, statSync(join(out, name)).size);
	assert.equal(
		artifact.sha512,
		createHash("sha512")
			.update(readFileSync(join(out, name)))
			.digest("base64"),
	);
	return out;
}

function replaceMacApp(image) {
	const app = join(temporary, "PrismaLens.app");
	const mount = mkdtempSync(join(temporary, "mnt-"));
	execFileSync("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-mountpoint",
		mount,
		image,
	]);
	try {
		rmSync(app, { recursive: true, force: true });
		execFileSync("ditto", [join(mount, "PrismaLens.app"), app]);
		execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
	} finally {
		execFileSync("hdiutil", ["detach", mount]);
	}
	return join(app, "Contents/MacOS/PrismaLens");
}

const digest = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");

async function waitFor(what, read) {
	const deadline = Date.now() + 180_000;
	while (Date.now() < deadline) {
		if (read()) return;
		await delay(500);
	}
	throw new Error(`Timed out waiting for ${what}`);
}

const powershell = (command, extra) =>
	execFileSync(
		resolveWindowsPowerShell(),
		["-NoProfile", "-NonInteractive", "-Command", command],
		{ encoding: "utf8", env: { ...process.env, ...extra } },
	).trim();

// An AppImage's processes inherit APPIMAGE; on Windows they, or the installer, outlive the app we spawned.
function stillRunning(executable) {
	if (windows)
		return (
			powershell(
				"Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and (($_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:SMOKE_DIR + '\\', 'OrdinalIgnoreCase')) -or $_.CommandLine -like ('*--upd' + 'ated*')) } | ForEach-Object ProcessId",
				// Process paths are long form; the runner's TEMP is an 8.3 short path.
				{ SMOKE_DIR: realpathSync.native(dirname(executable)) },
			) !== ""
		);
	return readdirSync("/proc").some((pid) => {
		if (!/^\d+$/.test(pid)) return false;
		try {
			return readFileSync(`/proc/${pid}/environ`, "utf8")
				.split("\0")
				.includes(`APPIMAGE=${executable}`);
		} catch (error) {
			if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code))
				return false;
			throw error;
		}
	});
}

// False while the installer is still replacing the binary.
function replaced(executable, to) {
	try {
		if (!windows)
			return digest(executable) === digest(published.get(basename(executable)));
		return powershell(
			"$ErrorActionPreference = 'Stop'; [IO.File]::Open($env:SMOKE_EXE, 'Open', 'Read', 'None').Close(); [Diagnostics.FileVersionInfo]::GetVersionInfo($env:SMOKE_EXE).ProductVersion",
			{ SMOKE_EXE: executable },
		).startsWith(to);
	} catch {
		return false;
	}
}

/** The key an app from before device keys never keeps, claimed the way today's window claims its own. */
async function claimDeviceKey({ baseUrl, token }) {
	// Loaded here: the refusal above has to work before the app is compiled.
	const { claimTerminalKey } = await import("../dist/session.js");
	const { pairOperatorSpawn } = await import("../dist/supervisor.js");
	const app = unpackedApp();
	const { command, args, env } = pairOperatorSpawn({
		execPath: app,
		// Inside the archive, which only Electron can read into.
		backendMain: join(
			dirname(app),
			"resources/prismalens.asar/prismalens/dist/bin/prismalens.js",
		),
		workspaceDir: workspace,
		env: process.env,
	});
	const keys = await claimTerminalKey({
		baseUrl,
		token,
		pairOperator: async () =>
			(await promisify(execFile)(command, args, { env, timeout: 60_000 }))
				.stdout,
	});
	assert.ok(keys, "The running app's session was given no device key");
	return keys.deviceKey;
}

async function update(
	executable,
	directory,
	channel,
	from,
	to,
	previous,
	about,
) {
	published.clear();
	for (const release of previous ? [previous, directory] : [directory])
		for (const name of readdirSync(release))
			published.set(name, join(release, name));
	const log = join(temporary, `${from}-${to}.log`);
	const owner = `native-${windows ? "nsis" : mac ? "dmg" : "appimage"}`;
	const sentinel = join(workspace, "update-sentinel.txt");
	const token = randomUUID();
	writeFileSync(sentinel, token);
	const journey =
		!windows && !mac && channel === "nightly"
			? {
					ready: join(temporary, "backend.json"),
					restart: join(temporary, "restart"),
					finish: join(temporary, "finish"),
				}
			: undefined;
	writeFileSync(
		control,
		JSON.stringify({
			log,
			expected: to,
			journey,
			checkNightlyPromotion: !!previous,
			about,
		}),
	);
	mkdirSync(join(workspace, "config"), { recursive: true });
	writeFileSync(
		join(workspace, "config", "channel.json"),
		JSON.stringify({ channel }),
	);
	const env = {
		...process.env,
		...(mac && {
			PRISMALENS_UPDATE_FEED: `http://127.0.0.1:${server.address().port}`,
		}),
		APPIMAGE_EXTRACT_AND_RUN: "1",
	};
	if (journey) {
		const agentBin = join(temporary, "agent-bin");
		mkdirSync(agentBin);
		installFakeAgent(agentBin, {
			session: "live-resume",
			binaries: ["opencode"],
			stateDir: join(temporary, "agent-state"),
		});
		env.PATH = `${agentBin}${delimiter}${env.PATH ?? ""}`;
		// Use the assembled PATH when the CI runner's login shell resets it.
		env.SHELL = "/bin/false";
		env.PRISMALENS_HARNESS = "opencode";
	}
	const app = spawn(executable, [], { env, stdio: "inherit" });
	let died;
	app.once("exit", (code, signal) => {
		died = signal ? `was killed by ${signal}` : `exited with code ${code}`;
	});
	const logText = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
	const reached = (entry) => {
		const log = logText();
		if (log.includes("Error:")) throw new Error(log.trim());
		return log.includes(entry);
	};
	const reported = (line) => logText().split(/\r?\n/).includes(line);
	try {
		await waitFor(`the ${channel} offer`, () => {
			if (reached(`offered ${to} on ${channel}`)) return true;
			if (died)
				throw new Error(
					`the ${from} app ${died} before it offered ${to}; its own output is above`,
				);
			return false;
		});
		if (journey) {
			await waitFor(`the ${from} download`, () => reached(`downloaded ${to}`));
			const backend = () => JSON.parse(readFileSync(journey.ready, "utf8"));
			let running = backend();
			assert.equal(running.version, from);
			running.deviceKey ??= await claimDeviceKey(running);
			const raw = (path, init) =>
				fetch(running.baseUrl + path, {
					signal: AbortSignal.timeout(10_000),
					...init,
					headers: {
						"content-type": "application/json",
						origin: running.baseUrl,
						...init.headers,
					},
				});
			await restartResumes.run(
				{
					agent: "scripted",
					workDir: temporary,
					runTimeoutMs: 120_000,
					async api(path, init = {}) {
						const res = await raw(`/api${path}`, {
							method: init.method,
							headers: {
								authorization: `Bearer ${running.token}`,
								"x-prismalens-device-key": running.deviceKey,
							},
							body:
								init.body === undefined ? undefined : JSON.stringify(init.body),
						});
						assert.ok(
							res.ok,
							`${path}: ${res.status} ${await res.clone().text()}`,
						);
						return res.json();
					},
					async restart() {
						rmSync(journey.ready);
						writeFileSync(journey.restart, "");
						await waitFor(`${to} to boot its backend`, () => {
							reached(`running ${to}`);
							return existsSync(journey.ready);
						});
						const next = backend();
						assert.equal(next.version, to);
						assert.notEqual(next.pid, running.pid);
						assert.ok(next.deviceKey, `${to} holds no device key`);
						console.log(
							`Updater relaunched ${to} with a new backend (PID ${running.pid} → ${next.pid})`,
						);
						running = next;
					},
				},
				{ threadRuns: [], log: console.log },
			);
			writeFileSync(journey.finish, "");
		}
		if (mac) {
			await waitFor(
				"checked disk image and quit",
				() => reached("verified ") && app.exitCode === 0,
			);
			const file = logText().match(/^verified (.+)$/m)?.[1];
			assert.ok(file?.startsWith(`${workspace}/PrismaLens-`));
			assert.equal(digest(file), digest(published.get(basename(file))));
			console.log(
				"Simulating the user's approved Finder replacement in the disposable directory",
			);
			const next = spawn(replaceMacApp(file), [], { env, stdio: "inherit" });
			await waitFor(
				"replacement to quit",
				() => reached(`installed ${to}`) && next.exitCode === 0,
			);
		}
		if (about === "quit") {
			await waitFor(
				`the idle quit of ${from}`,
				() => reached("idle quit") && app.exitCode !== null,
			);
			assert.equal(app.exitCode, 0);
			assert.ok(reported("idle quit"), logText());
			await waitFor(
				`the installer to put ${to} in place`,
				() => replaced(executable, to) && !stillRunning(executable),
			);
			// Quitting installs without relaunching; the next launch is ours.
			assert.ok(!logText().includes(`running ${to}`), logText());
			const next = spawn(executable, [], { env, stdio: "inherit" });
			try {
				await waitFor(
					`${to} to start and quit`,
					() => reached(`installed ${to}`) && next.exitCode !== null,
				);
				assert.equal(next.exitCode, 0);
			} finally {
				next.kill();
			}
		}
		await waitFor(`the updated app to start at ${to}`, () =>
			reached(`installed ${to}`),
		);
		if (!mac)
			await waitFor(
				`every ${to} process to exit`,
				() => !stillRunning(executable),
			);
		assert.ok(reported(`running ${from} (${owner})`), logText());
		assert.ok(reported(`running ${to} (${owner})`), logText());
		assert.ok(reported(`installed ${to}`), logText());
		if (about)
			assert.ok(
				reported(`About ${about} ${from} -> ${to} on ${channel} (${owner})`),
				logText(),
			);
		if (!windows && !mac)
			assert.equal(
				digest(executable),
				digest(published.get(basename(executable))),
			);
		assert.equal(readFileSync(sentinel, "utf8"), token);
		console.log(`Verified ${from} → ${to} on ${channel} at ${executable}`);
	} finally {
		console.log(logText());
		app.kill();
		if (journey && existsSync(journey.ready)) {
			const running = JSON.parse(readFileSync(journey.ready, "utf8"));
			if (running.version === to) {
				safeToRemoveWorkspace = false;
				writeFileSync(journey.finish, "");
				await waitFor("the relaunched app and backend to stop", () =>
					[running.appPid, running.pid].every((pid) => {
						try {
							process.kill(pid, 0);
							return false;
						} catch (error) {
							if (error.code !== "ESRCH") throw error;
							return true;
						}
					}),
				);
				safeToRemoveWorkspace = true;
			}
		}
	}
}

try {
	if (!verifyReleaseSigning)
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
	const key = join(temporary, "update-private-key.pem");
	mkdirSync(workspace);
	// The control files below land in the home first, so it needs its marker or the app refuses it.
	writeFileSync(
		join(workspace, "home.json"),
		JSON.stringify({
			format: 1,
			instanceId: randomUUID(),
			port: 6473,
			createdBy: "update-smoke",
			createdAt: new Date().toISOString(),
		}),
	);
	writeFileSync(pointer, control);
	if (verifyReleaseSigning) {
		assert.ok(windows, "Release signing proof requires Windows");
		assert.ok(signingKey, "Missing ELECTRON_BUILDER_UPDATE_SIGN_KEY");
	} else {
		writeFileSync(key, generateUpdateSigningKeypair().privateKeyPem, {
			mode: 0o600,
		});
	}
	const env = {
		...process.env,
		...(verifyReleaseSigning
			? { ELECTRON_BUILDER_UPDATE_SIGN_KEY: signingKey }
			: {
					ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE: key,
					PRISMALENS_DESKTOP_BUILD_UPDATE_FEED: `http://127.0.0.1:${server.address().port}`,
				}),
	};
	const [stable, nightly, nextStable, nextPatch] = (() => {
		try {
			// The About legs and their 1.1.1 build are for the in-place updaters.
			const builds = verifyReleaseSigning
				? versions.slice(0, 2)
				: mac
					? versions.slice(0, 3)
					: versions;
			return builds.map((version) => build(version, env));
		} finally {
			rmSync(key, { force: true });
		}
	})();
	if (!verifyReleaseSigning) {
		const filename = readdirSync(stable).find((name) =>
			name.endsWith(extension),
		);
		assert.ok(filename, `expected a ${extension} installer`);
		let executable;
		if (windows) {
			const installed = join(temporary, "installed");
			execFileSync(join(stable, filename), ["/S", `/D=${installed}`], {
				stdio: "inherit",
			});
			executable = join(installed, "PrismaLens.exe");
		} else if (mac) executable = replaceMacApp(join(stable, filename));
		else {
			executable = join(temporary, filename);
			copyFileSync(join(stable, filename), executable);
			chmodSync(executable, 0o755);
		}
		await update(executable, nightly, "nightly", versions[0], versions[1]);
		await update(
			executable,
			nextStable,
			"stable",
			versions[1],
			versions[2],
			nightly,
			mac ? undefined : "restart",
		);
		if (!mac)
			await update(
				executable,
				nextPatch,
				"stable",
				versions[2],
				versions[3],
				undefined,
				"quit",
			);
	}
} finally {
	server.close();
	writeFileSync(packageFile, original);
	try {
		if (safeToRemoveWorkspace)
			rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
	} catch (error) {
		console.warn(`Runner will clean up ${temporary}: ${error.message}`);
	}
}
