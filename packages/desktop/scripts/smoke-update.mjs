// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { extractFile } from "@electron/asar";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const packageFile = join(desktop, "package.json");
const original = readFileSync(packageFile, "utf8");
const temporary = mkdtempSync(join(tmpdir(), "prismalens-update-"));
const windows = process.platform === "win32";
const target = windows ? "native" : "appimage";
const extension = windows ? ".exe" : ".AppImage";
const versions = ["1.0.0", "1.1.0-nightly.20261207.1", "1.1.0"];
const published = new Map();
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
	writeFileSync(
		packageFile,
		JSON.stringify({ ...JSON.parse(original), version }, null, "\t"),
	);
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
	const manifest = readdirSync(out).find((name) => name.endsWith(".yml"));
	assert.ok(manifest, `expected a manifest for ${version}`);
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

async function update(executable, directory, channel, from, to) {
	published.clear();
	for (const name of readdirSync(directory))
		published.set(name, join(directory, name));
	const log = join(temporary, `${channel}.log`);
	const workspace = join(temporary, "workspace");
	mkdirSync(workspace, { recursive: true });
	writeFileSync(
		join(workspace, "update-channel.json"),
		JSON.stringify({ channel }),
	);
	const env = {
		...process.env,
		APPIMAGE_EXTRACT_AND_RUN: "1",
		PRISMALENS_WORKSPACE_DIR: workspace,
		PRISMALENS_DESKTOP_UPDATE_SMOKE: log,
		PRISMALENS_DESKTOP_UPDATE_SMOKE_VERSION: to,
	};
	delete env.PRISMALENS_UPDATE_CHANNEL;
	const launch = () => spawn(executable, [], { env, stdio: "inherit" });
	const app = launch();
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
		if (windows) {
			const archive = join(dirname(executable), "resources", "app.asar");
			await waitFor(`the installed archive to contain ${to}`, () => {
				try {
					return (
						JSON.parse(extractFile(archive, "package.json").toString())
							.version === to
					);
				} catch {
					return false;
				}
			});
			if (!logText().includes(`installed ${to}`)) launch();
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
	}
}

try {
	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const key = join(temporary, "update-private-key.pem");
	const entry = createRequire(packageFile).resolve("electron-builder");
	node([
		resolve(dirname(entry), "../cli.js"),
		"create-update-key",
		"--out",
		key,
	]);
	const env = {
		...process.env,
		ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE: key,
		PRISMALENS_DESKTOP_BUILD_UPDATE_FEED: `http://127.0.0.1:${server.address().port}`,
	};
	delete env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
	const [stable, nightly, nextStable] = versions.map((version) =>
		build(version, env),
	);
	const filename = readdirSync(stable).find((name) => name.endsWith(extension));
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
	await update(executable, nextStable, "stable", versions[1], versions[2]);
} finally {
	server.close();
	writeFileSync(packageFile, original);
	rmSync(temporary, { recursive: true, force: true, maxRetries: 5 });
}
