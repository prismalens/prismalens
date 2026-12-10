#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// A real 0.5.x home: the published release's own `pl up` writes it, then is stopped.
//   node scripts/install/legacy-home-from-release.mjs <dir> [--version 0.5.11] [--cache <dir>] [--archive <file>]
// CI builds it once per release version and caches it; tests copy it with `copyLegacyHome`, which
// reads the built home from PRISMALENS_LEGACY_HOME. Prints the home's files, `/`-separated, as JSON.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const REPO = "prismalens/prismalens";
const READY_MS = 120_000;

function target(platform = process.platform, arch = process.arch) {
	const cpu = arch === "arm64" ? "arm64" : "x64";
	if (platform === "win32")
		return { id: `win32-${cpu}`, ext: "zip", pl: "pl.cmd" };
	if (platform === "darwin" || platform === "linux")
		return { id: `${platform}-${cpu}`, ext: "tar.gz", pl: "pl" };
	throw new Error(`no published 0.5.x archive for ${platform}`);
}

async function download(url, to) {
	const res = await fetch(url, { redirect: "follow" });
	if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
	const { createWriteStream } = await import("node:fs");
	await pipeline(res.body, createWriteStream(to));
}

async function sha256(file) {
	const hash = createHash("sha256");
	await pipeline(createReadStream(file), hash);
	return hash.digest("hex");
}

function freePort() {
	return new Promise((ok, fail) => {
		const server = createServer();
		server.once("error", fail);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => ok(port));
		});
	});
}

/** The release archive for this host, verified against the release's SHA256SUMS. */
export async function fetchRelease({ version, cache, archive }) {
	const t = target();
	const name = `prismalens-${version}-${t.id}.${t.ext}`;
	mkdirSync(cache, { recursive: true });
	const file = archive ?? join(cache, name);
	if (!existsSync(file)) {
		const base = `https://github.com/${REPO}/releases/download/v${version}`;
		await download(`${base}/${name}`, file);
		await download(`${base}/SHA256SUMS`, join(cache, `SHA256SUMS-${version}`));
	}
	const sums = join(cache, `SHA256SUMS-${version}`);
	if (existsSync(sums)) {
		const line = readFileSync(sums, "utf8")
			.split("\n")
			.find((l) => l.trim().endsWith(name));
		const want = line?.trim().split(/\s+/)[0];
		const got = await sha256(file);
		if (want && want !== got)
			throw new Error(`${name}: sha256 ${got}, SHA256SUMS says ${want}`);
	}
	const out = join(cache, `${version}-${t.id}`);
	if (!existsSync(out)) {
		mkdirSync(out, { recursive: true });
		// Windows ships bsdtar, which reads zip; GNU tar on a Git Bash PATH does not.
		const tar =
			process.platform === "win32"
				? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
				: "tar";
		const r = spawnSync(tar, ["-xf", file, "-C", out], { encoding: "utf8" });
		if (r.status !== 0) {
			rmSync(out, { recursive: true, force: true });
			throw new Error(`extracting ${file}: ${r.stderr}`);
		}
	}
	const root = join(out, `prismalens-${version}-${t.id}`);
	return join(root, "bin", t.pl);
}

/** Start the release's `pl up` on `dir`, wait until it says it is ready, then stop it. */
export async function makeRealLegacyHome(dir, opts = {}) {
	const version = opts.version ?? "0.5.11";
	const cache =
		opts.cache ?? join(tmpdir(), `prismalens-${version}-fixture-cache`);
	const pl = await fetchRelease({ version, cache, archive: opts.archive });
	const port = await freePort();
	const scratch = mkdtempSync(join(tmpdir(), "pl-legacy-run-"));
	const child = spawn(
		pl,
		["up", "--workspace", resolve(dir), "--port", String(port), "--no-open"],
		{
			shell: process.platform === "win32",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				...process.env,
				PRISMALENS_TELEMETRY: "off",
				TMPDIR: scratch,
				TEMP: scratch,
				TMP: scratch,
			},
		},
	);
	let out = "";
	try {
		await new Promise((ok, fail) => {
			const timer = setTimeout(
				() => fail(new Error(`not ready in ${READY_MS} ms:\n${out}`)),
				READY_MS,
			);
			const on = (d) => {
				out += d;
				if (out.includes("is ready at")) {
					clearTimeout(timer);
					ok();
				}
			};
			child.stdout.on("data", on);
			child.stderr.on("data", on);
			child.once("exit", (code) => {
				clearTimeout(timer);
				fail(new Error(`pl up exited ${code} before it was ready:\n${out}`));
			});
		});
		const lock = JSON.parse(readFileSync(join(dir, "prismalens.lock"), "utf8"));
		if (process.platform === "win32")
			spawnSync("taskkill", ["/PID", String(lock.pid), "/T", "/F"]);
		else process.kill(lock.pid, "SIGTERM");
		await new Promise((r) => setTimeout(r, 2000));
	} finally {
		child.kill();
		rmSync(scratch, { recursive: true, force: true });
	}
	return { files: listFiles(dir), port };
}

/** Copy the built 0.5.x home (PRISMALENS_LEGACY_HOME) into `dir`; throws when it was not built. */
export function copyLegacyHome(dir, from = process.env.PRISMALENS_LEGACY_HOME) {
	if (!from || !existsSync(join(from, "prismalens.db")))
		throw new Error(
			`no built 0.5.x home at PRISMALENS_LEGACY_HOME (${from ?? "unset"}); build one with ` +
				"node scripts/install/legacy-home-from-release.mjs <dir> and point PRISMALENS_LEGACY_HOME at it",
		);
	cpSync(from, dir, { recursive: true });
	return listFiles(dir);
}

/** Every file under `dir`, `/`-separated, to its sha256. */
export function inventory(dir) {
	const out = {};
	for (const file of listFiles(dir))
		out[file] = createHash("sha256")
			.update(readFileSync(join(dir, ...file.split("/"))))
			.digest("hex");
	return out;
}

export function listFiles(dir) {
	const out = [];
	const walk = (abs) => {
		for (const name of readdirSync(abs).sort()) {
			const child = join(abs, name);
			if (statSync(child).isDirectory()) walk(child);
			else out.push(relative(dir, child).split(sep).join("/"));
		}
	};
	walk(dir);
	return out;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const args = process.argv.slice(2);
	const flag = (n) => {
		const i = args.indexOf(n);
		return i < 0 ? undefined : args.splice(i, 2)[1];
	};
	const version = flag("--version");
	const cache = flag("--cache");
	const archive = flag("--archive");
	const [dir] = args;
	if (!dir) {
		console.error(
			"usage: legacy-home-from-release.mjs <dir> [--version v] [--cache dir] [--archive file]",
		);
		process.exit(2);
	}
	mkdirSync(dir, { recursive: true });
	const { files } = await makeRealLegacyHome(dir, { version, cache, archive });
	console.log(JSON.stringify(files, null, 1));
}
