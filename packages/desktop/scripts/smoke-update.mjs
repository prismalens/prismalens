// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { installFakeAgent } from "../../../scripts/fakes/fake-acp-agent.mjs";
import { restartResumes } from "../../../scripts/journeys/restart-resumes.mjs";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const packageFile = join(desktop, "package.json");
const original = readFileSync(packageFile, "utf8");
const temporary = mkdtempSync(join(tmpdir(), "prismalens-update-"));
const workspace = join(temporary, "workspace");
const control = join(workspace, "update-smoke.json");
const pointer = join(temporary, "update-smoke-control.txt");
const windows = process.platform === "win32";
const target = windows ? "native" : "appimage";
const extension = windows ? ".exe" : ".AppImage";
const verifyReleaseSigning = process.env.VERIFY_RELEASE_SIGNING === "true";
const signingKey = process.env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
delete process.env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
const versions = ["1.0.0", "1.1.0-nightly.20261207.1", "1.1.0"];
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

function node(args, env = process.env) {
	execFileSync(process.execPath, args, { cwd: desktop, stdio: "inherit", env });
}

function build(version, env) {
	const pkg = JSON.parse(original);
	pkg.version = version;
	pkg.build.fileOptions.extraResources.push({
		from: pointer,
		to: "update-smoke-control.txt",
	});
	writeFileSync(packageFile, JSON.stringify(pkg, null, "\t"));
	const out = join(temporary, version);
	const script = join(desktop, "scripts", "build-app.mjs");
	node(
		[
			script,
			target,
			"--channel",
			version.includes("-nightly.") ? "nightly" : "release",
			"--out",
			out,
		],
		env,
	);
	const manifest = `${version.includes("-nightly.") ? "nightly" : "latest"}${windows ? "" : "-linux"}.yml`;
	assert.match(readFileSync(join(out, manifest), "utf8"), /^signature: \S+/m);
	return out;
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

async function update(executable, directory, channel, from, to, previous) {
	published.clear();
	for (const release of previous ? [previous, directory] : [directory])
		for (const name of readdirSync(release))
			published.set(name, join(release, name));
	const log = join(temporary, `${channel}.log`);
	const journey =
		!windows && channel === "nightly"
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
		}),
	);
	mkdirSync(join(workspace, "config"), { recursive: true });
	writeFileSync(
		join(workspace, "config", "channel.json"),
		JSON.stringify({ channel }),
	);
	const env = {
		...process.env,
		APPIMAGE_EXTRACT_AND_RUN: "1",
	};
	if (journey) {
		const agentBin = join(temporary, "agent-bin");
		mkdirSync(agentBin);
		installFakeAgent(agentBin, {
			session: "intake",
			binaries: ["opencode"],
			stateDir: join(temporary, "agent-state"),
		});
		env.PATH = `${agentBin}${delimiter}${env.PATH ?? ""}`;
		// Use the assembled PATH when the CI runner's login shell resets it.
		env.SHELL = "/bin/false";
		env.PRISMALENS_HARNESS = "opencode";
	}
	const app = spawn(executable, [], { env, stdio: "inherit" });
	const logText = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
	const reached = (entry) => {
		const log = logText();
		if (log.includes("Error:")) throw new Error(log.trim());
		return log.includes(entry);
	};
	try {
		await waitFor(`the ${channel} offer`, () =>
			reached(`offered ${to} on ${channel}`),
		);
		if (journey) {
			await waitFor(`the ${from} download`, () => reached(`downloaded ${to}`));
			const backend = () => JSON.parse(readFileSync(journey.ready, "utf8"));
			let running = backend();
			assert.equal(running.version, from);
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
							headers: { authorization: `Bearer ${running.token}` },
							body:
								init.body === undefined ? undefined : JSON.stringify(init.body),
						});
						assert.ok(
							res.ok,
							`${path}: ${res.status} ${await res.clone().text()}`,
						);
						return res.json();
					},
					sendAlert: (body) =>
						raw("/api/webhooks/prometheus", {
							method: "POST",
							headers: {
								// secrets/webhook.secret is SecretFiles["PRISMALENS_WEBHOOK_SECRET"] in @prismalens/config.
								authorization: `Bearer ${readFileSync(join(workspace, "secrets", "webhook.secret"), "utf8").trim()}`,
							},
							body: JSON.stringify(body),
						}),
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
						console.log(
							`Updater relaunched ${to} with a new backend (PID ${running.pid} → ${next.pid})`,
						);
						running = next;
					},
				},
				{ investigations: [], log: console.log },
			);
			writeFileSync(journey.finish, "");
		}
		await waitFor(`the updated app to start at ${to}`, () =>
			reached(`installed ${to}`),
		);
		assert.match(
			logText(),
			new RegExp(
				`running ${from.replaceAll(".", "\\.")} \\(native-${windows ? "nsis" : "appimage"}\\)`,
			),
		);
		if (!windows)
			assert.equal(
				digest(executable),
				digest(published.get(basename(executable))),
			);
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
	const cli = resolve(
		dirname(createRequire(packageFile).resolve("electron-builder")),
		"../cli.js",
	);
	if (verifyReleaseSigning) {
		assert.ok(windows, "Release signing proof requires Windows");
		assert.ok(signingKey, "Missing ELECTRON_BUILDER_UPDATE_SIGN_KEY");
	} else {
		node([cli, "create-update-key", "--out", key]);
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
	const [stable, nightly, nextStable] = (() => {
		try {
			const builds = verifyReleaseSigning ? versions.slice(0, 2) : versions;
			return builds.map((version) => {
				if (verifyReleaseSigning) {
					// The next build replaces the installer that the old manifest refers to.
					for (const name of ["latest.yml", "nightly.yml"])
						rmSync(join(desktop, "release", name), { force: true });
				}
				const out = build(version, env);
				if (verifyReleaseSigning)
					node([
						cli,
						"verify",
						"release",
						"-c.win.sign=false",
						"-c.win.verifyUpdateCodeSignature=false",
					]);
				return out;
			});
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
		} else {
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
