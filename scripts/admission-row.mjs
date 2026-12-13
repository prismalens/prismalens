#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// One candidate admission row (#1468): install the candidate's exact staged bytes the way this
// owner ships them, boot it, and check NM-01 (a real 0.5 home is refused untouched). Writes
// row.json only when every check passes. docs/contributing/release-admission.md has the runbook.
//   node scripts/admission-row.mjs run --row <row json> --channel <c> --tag <t> --version <v>
//     --sums-sha256 <d> --stage <dir> --legacy-home <dir> [--launcher <tgz>] [--lineage <file>]
//     [--published <file>] [--fault none|digest-mismatch] --out <row.json>
// <stage>/v<version>/ holds the draft's assets and SHA256SUMS, as the install scripts' base URL wants.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { inventory } from "./install/legacy-home-from-release.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const MESSAGES = JSON.parse(
	readFileSync(join(here, "install", "home-roots.json"), "utf8"),
).messages;
const EMPTY_SHA256 =
	"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const READY_MS = 120_000;
const SMOKE_MS = 180_000;
const LEGACY = "0.5.11";
const win = process.platform === "win32";

/** SHA256SUMS text to { name: lowercase digest }; a nonblank line that isn't one is an error. */
export function parseSums(text) {
	const sums = {};
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
		if (!m) throw new Error(`malformed SHA256SUMS line: ${line}`);
		sums[m[2]] = m[1].toLowerCase();
	}
	return sums;
}

const sha256 = (file) =>
	createHash("sha256").update(readFileSync(file)).digest("hex");

/** Checks the staged SHA256SUMS against the attested digest, then each requested asset against it. */
export function checkStaged({ dir, sumsText, sumsSha256, files }) {
	const got = createHash("sha256").update(sumsText).digest("hex");
	if (got !== sumsSha256)
		throw new Error(
			`staged SHA256SUMS digest ${got} != expected ${sumsSha256}`,
		);
	const sums = parseSums(sumsText);
	const assets = {};
	for (const name of files) {
		if (!sums[name]) throw new Error(`${name} isn't listed in SHA256SUMS`);
		const file = join(dir, name);
		if (!existsSync(file)) throw new Error(`missing staged asset ${name}`);
		const hash = sha256(file);
		if (hash !== sums[name])
			throw new Error(`staged asset ${name} hash ${hash} != ${sums[name]}`);
		assets[name] = hash;
	}
	return { assets };
}

/** First support only: an owner with a predecessor needs update mode, which #1402 owns. */
export function modeFor(predecessor) {
	if (predecessor) throw new Error("update mode is not built (#1402)");
	return "first-support";
}

/** The passing row record; throws on the first failed check, install then boot then nm01. */
export function rowResult({
	row,
	channel,
	tag,
	version,
	sumsSha256,
	assets,
	checks,
	run,
}) {
	for (const check of ["install", "boot", "nm01"])
		if (checks[check] !== "pass")
			throw new Error(`row ${row.id} did not pass: ${check}=${checks[check]}`);
	return {
		schema: 1,
		row: row.id,
		owner: row.owner,
		os: row.os,
		channel,
		tag,
		version,
		mode: "first-support",
		source: null,
		target: { sums: sumsSha256, assets },
		checks,
		result: "pass",
		run,
	};
}

export const legacyMessage = (home) =>
	MESSAGES.legacy.replaceAll("{home}", home);

/** What NM-01 expects from a 0.6 CLI or desktop app pointed at a 0.5 home. */
export function nm01Expectation(kind, home) {
	if (kind === "cli")
		return { exit: 1, stderr: `[error] ${legacyMessage(home)}` };
	// The desktop's release-smoke exit for a refused home: SMOKE_REFUSED_EXIT in packages/desktop/src/main.ts.
	if (kind === "desktop") return { exit: 3, stderr: legacyMessage(home) };
	throw new Error(`unknown NM-01 kind ${kind}`);
}

// ---- the runner: real installs, so CI only ----

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function sh(file, args, opts = {}) {
	console.log(`$ ${file} ${args.join(" ")}`);
	const r = spawnSync(file, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 * 1024 * 1024,
		...opts,
	});
	process.stdout.write(r.stdout ?? "");
	process.stderr.write(r.stderr ?? "");
	if (r.status !== 0)
		throw new Error(
			`${file} ${args.join(" ")} exited ${r.status ?? r.error?.message}`,
		);
	return (r.stdout ?? "").trim();
}

const pwsh = (script, env = process.env) =>
	sh("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { env });

async function download(url, to) {
	const res = await fetch(url, { redirect: "follow" });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	writeFileSync(to, Buffer.from(await res.arrayBuffer()));
	return to;
}
const legacyAsset = (name, dir) =>
	download(
		`https://github.com/prismalens/prismalens/releases/download/v${LEGACY}/${name}`,
		join(dir, name),
	);

function findUnder(dir, test) {
	for (const entry of readdirSync(dir, {
		recursive: true,
		withFileTypes: true,
	}))
		if (test(entry)) return join(entry.parentPath, entry.name);
	throw new Error(`nothing under ${dir} matched`);
}

function unzip(file, to) {
	mkdirSync(to, { recursive: true });
	if (process.platform === "linux") sh("unzip", ["-q", file, "-d", to]);
	// macOS keeps the app's symlinks and signature only through ditto.
	else if (process.platform === "darwin") sh("ditto", ["-x", "-k", file, to]);
	else
		sh(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), [
			"-xf",
			file,
			"-C",
			to,
		]);
}

const cliVersion = (pl, env) =>
	sh(
		win ? "cmd.exe" : pl,
		win ? ["/d", "/c", pl, "--version"] : ["--version"],
		{ env },
	);

/** The installer row installs the desktop app too when it stages an app zip, as `curl | sh` does. */
export function installerDesktop(row) {
	return row.artifacts.some((n) => /^PrismaLens-.+-unsigned\.zip$/.test(n));
}

/** Where the install scripts put the desktop app's executable. */
export function installedDesktopExe(
	platform,
	{ home, xdgDataHome, localAppData, version },
) {
	if (platform === "win32")
		return win32.join(
			localAppData,
			"prismalens",
			"desktop",
			version,
			"PrismaLens.exe",
		);
	if (platform === "darwin")
		return join(
			home,
			"Applications",
			"PrismaLens.app",
			"Contents",
			"MacOS",
			"PrismaLens",
		);
	return join(
		xdgDataHome || join(home, ".local", "share"),
		"prismalens",
		"desktop",
		"app",
		"prismalens",
	);
}

/**
 * Installs this owner's candidate and returns how to run it: `{ kind: "cli", pl }` or
 * `{ kind: "desktop", exe, env }`, or both for an installer row that stages the app.
 * installer, nsis and deb install 0.5 first, then upgrade.
 */
async function install(ctx) {
	const { owner, dir, stage, version, scratch, env } = ctx;
	const asset = (id) =>
		join(
			dir,
			ctx.row.artifacts.find((n) => id.test(n)),
		);
	const checkVersion = (pl) => {
		const got = cliVersion(pl, env);
		if (got !== version)
			throw new Error(`pl --version printed "${got}", expected ${version}`);
		return { kind: "cli", pl };
	};
	if (owner === "installer") {
		const desktop = installerDesktop(ctx.row);
		const withDesktop = (cli) =>
			desktop
				? [
						cli,
						{
							kind: "desktop",
							exe: installedDesktopExe(process.platform, {
								home: homedir(),
								xdgDataHome: process.env.XDG_DATA_HOME,
								localAppData: process.env.LOCALAPPDATA,
								version,
							}),
						},
					]
				: [cli];
		const base = {
			...env,
			PRISMALENS_DESKTOP: desktop ? "1" : "0",
			PRISMALENS_NO_MODIFY_PATH: "1",
			NO_COLOR: "1",
		};
		const fresh = {
			...base,
			PRISMALENS_RELEASE_BASE_URL: pathToFileURL(stage).href,
			PRISMALENS_VERSION: version,
		};
		if (win) {
			const old = await legacyAsset("install.ps1", scratch);
			pwsh(`& '${old}' -Version ${LEGACY} -NoModifyPath`, base);
			pwsh(
				`& '${join(dir, "install.ps1")}' -Version ${version} -NoModifyPath`,
				fresh,
			);
			return withDesktop(
				checkVersion(
					join(process.env.LOCALAPPDATA, "prismalens", "bin", "pl.cmd"),
				),
			);
		}
		const old = await legacyAsset("install.sh", scratch);
		sh("sh", [old, "--version", LEGACY], { env: base });
		sh("sh", [join(dir, "install.sh"), "--version", version], { env: fresh });
		return withDesktop(checkVersion(join(homedir(), ".local", "bin", "pl")));
	}
	if (owner === "npm") {
		if (!ctx.launcher) throw new Error("the npm row needs --launcher <tgz>");
		const prefix = join(scratch, "npm");
		sh(
			win ? "npm.cmd" : "npm",
			["install", "-g", "--prefix", prefix, ctx.launcher],
			{ env, shell: win },
		);
		const launched = {
			...env,
			PRISMALENS_RELEASE_BASE_URL: pathToFileURL(stage).href,
		};
		ctx.env = launched;
		const got = cliVersion(
			win ? join(prefix, "pl.cmd") : join(prefix, "bin", "pl"),
			launched,
		);
		if (got !== version)
			throw new Error(`pl --version printed "${got}", expected ${version}`);
		return {
			kind: "cli",
			pl: win ? join(prefix, "pl.cmd") : join(prefix, "bin", "pl"),
		};
	}
	if (owner === "native-nsis") {
		const old = await legacyAsset(
			`PrismaLens-Setup-${LEGACY}-win-x64-unsigned.exe`,
			scratch,
		);
		sh(old, ["/S"]);
		sh(asset(/\.exe$/), ["/S"]);
		const location = pwsh(
			"$k = Get-ChildItem 'HKCU:\\Software' | Where-Object { (Get-ItemProperty $_.PSPath).ShortcutName -eq 'PrismaLens' } | Select-Object -First 1; (Get-ItemProperty $k.PSPath).InstallLocation",
		);
		return { kind: "desktop", exe: join(location, "PrismaLens.exe") };
	}
	if (owner === "native-dmg") {
		const mount = join(scratch, "mnt");
		mkdirSync(mount);
		sh("hdiutil", [
			"attach",
			"-readonly",
			"-nobrowse",
			"-mountpoint",
			mount,
			asset(/\.dmg$/),
		]);
		const app = join(scratch, "Applications", "PrismaLens.app");
		mkdirSync(join(scratch, "Applications"));
		sh("ditto", [join(mount, "PrismaLens.app"), app]);
		sh("hdiutil", ["detach", mount]);
		return {
			kind: "desktop",
			exe: join(app, "Contents", "MacOS", "PrismaLens"),
		};
	}
	if (owner === "native-deb") {
		const old = await legacyAsset(
			`prismalens-app_${LEGACY}_amd64-unsigned.deb`,
			scratch,
		);
		sh("sudo", ["apt-get", "install", "-y", old]);
		sh("sudo", [
			"apt-get",
			"install",
			"-y",
			"--allow-downgrades",
			asset(/\.deb$/),
		]);
		return { kind: "desktop", exe: "/opt/PrismaLens/prismalens" };
	}
	if (owner === "native-appimage") {
		const exe = asset(/\.AppImage$/);
		chmodSync(exe, 0o755);
		return { kind: "desktop", exe, env: { APPIMAGE_EXTRACT_AND_RUN: "1" } };
	}
	if (owner === "portable") {
		const to = join(scratch, "portable");
		unzip(asset(/\.zip$/), to);
		const exe =
			process.platform === "darwin"
				? join(
						findUnder(
							to,
							(e) => e.isDirectory() && e.name === "PrismaLens.app",
						),
						"Contents",
						"MacOS",
						"PrismaLens",
					)
				: findUnder(
						to,
						(e) =>
							e.isFile() && e.name === (win ? "PrismaLens.exe" : "prismalens"),
					);
		return { kind: "desktop", exe };
	}
	throw new Error(`no admission recipe for owner ${owner}`);
}

/**
 * Runs `file` until it exits or `ms` passes; resolves { code, stdout, stderr, timedOut }. On a
 * timeout the whole tree is killed and the wait for its pipes to close is bounded.
 */
function launch(file, args, env, ms) {
	return new Promise((resolve) => {
		const cmd = win && file.endsWith(".cmd");
		const child = spawn(
			cmd ? "cmd.exe" : file,
			cmd ? ["/d", "/c", file, ...args] : args,
			{ env, stdio: ["ignore", "pipe", "pipe"], detached: !win },
		);
		let stdout = "";
		let stderr = "";
		let done = false;
		let timedOut = false;
		const finish = (result) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			resolve({ stdout, stderr, timedOut, ...result });
		};
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		const timer = setTimeout(() => {
			timedOut = true;
			stopTree(child.pid);
			setTimeout(() => finish({ code: null }), 10_000);
		}, ms);
		child.on("close", (code) => finish({ code: timedOut ? null : code }));
		child.on("error", (error) =>
			finish({ code: null, stderr: `${stderr}${error.message}` }),
		);
	});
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

/** Polls /health/ready on `port` while `child` lives; each probe is bounded by the deadline. */
async function ready(port, ms, child) {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (child.exitCode !== null || child.signalCode !== null) return false;
		try {
			const left = Math.max(1, Math.min(5000, deadline - Date.now()));
			const res = await fetch(`http://127.0.0.1:${port}/health/ready`, {
				signal: AbortSignal.timeout(left),
			});
			if (res.status === 200) return true;
		} catch {}
		await wait(1000);
	}
	return false;
}

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** Kills the process tree under `pid`; throws if it is still alive afterwards. */
function stopTree(pid) {
	if (win) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"]);
	else
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			if (alive(pid)) process.kill(pid, "SIGKILL");
		}
}

async function killTree(pid) {
	stopTree(pid);
	for (let i = 0; i < 20 && alive(pid); i++) await wait(500);
	if (alive(pid)) throw new Error(`process ${pid} is still running after kill`);
}

/** CLI: `pl up` answers /health/ready 200 in time. Desktop: the release smoke renders and exits 0. */
async function boot(app, ctx) {
	const home = join(ctx.scratch, app.kind, "boot-home");
	if (app.kind === "cli") {
		const port = await freePort();
		const cmd = win && app.pl.endsWith(".cmd");
		const child = spawn(
			cmd ? "cmd.exe" : app.pl,
			[
				...(cmd ? ["/d", "/c", app.pl] : []),
				"up",
				"--home",
				home,
				"--port",
				String(port),
				"--no-open",
			],
			{
				env: { ...ctx.env, PRISMALENS_TELEMETRY: "off" },
				stdio: "inherit",
				detached: !win,
			},
		);
		try {
			if (!(await ready(port, READY_MS, child)))
				throw new Error(
					child.exitCode !== null
						? `pl up exited ${child.exitCode} before it was ready`
						: `pl up didn't answer /health/ready 200 within ${READY_MS} ms`,
				);
		} finally {
			await killTree(child.pid);
		}
		return;
	}
	const png = join(ctx.scratch, `${ctx.row.id.replace("/", "-")}.png`);
	const r = await launch(
		app.exe,
		[],
		{
			...ctx.env,
			...app.env,
			PRISMALENS_DESKTOP_SMOKE: png,
			PRISMALENS_HOME: home,
			PRISMALENS_TELEMETRY: "off",
		},
		SMOKE_MS,
	);
	process.stderr.write(r.stderr);
	if (!(existsSync(png) && statSync(png).size > 10_000))
		throw new Error(
			`the desktop app rendered no smoke screenshot (${r.timedOut ? `timed out after ${SMOKE_MS} ms` : `exit ${r.code}`})`,
		);
	if (r.code !== 0) throw new Error(`the desktop smoke exited ${r.code}`);
	if (ctx.screenshots)
		cpSync(png, join(ctx.screenshots, `${ctx.row.id.replace("/", "-")}.png`));
}

/** NM-01: pointed at a copy of a real 0.5 home, the candidate refuses with the pinned message and changes no byte. */
async function nm01(app, ctx) {
	const home = join(ctx.scratch, app.kind, "legacy-home");
	cpSync(ctx.legacyHome, home, { recursive: true });
	const before = inventory(home);
	const want = nm01Expectation(app.kind, home);
	const r =
		app.kind === "cli"
			? await launch(
					app.pl,
					["up", "--home", home, "--no-open"],
					{ ...ctx.env, PRISMALENS_TELEMETRY: "off" },
					READY_MS,
				)
			: await launch(
					app.exe,
					[],
					{
						...ctx.env,
						...app.env,
						PRISMALENS_DESKTOP_SMOKE: join(ctx.scratch, app.kind, "nm01.png"),
						PRISMALENS_HOME: home,
						PRISMALENS_TELEMETRY: "off",
					},
					SMOKE_MS,
				);
	const lines = r.stderr.split(/\r?\n/).map((l) => l.trim());
	if (r.code !== want.exit)
		throw new Error(
			`NM-01 ${r.timedOut ? "timed out" : `exited ${r.code}`}, expected exit ${want.exit}:\n${r.stderr}`,
		);
	if (!lines.includes(want.stderr))
		throw new Error(`NM-01 stderr lacks the 0.5 message:\n${r.stderr}`);
	const after = inventory(home);
	if (JSON.stringify(after) !== JSON.stringify(before))
		throw new Error("NM-01 changed the 0.5 home's bytes");
}

async function run(a) {
	const { predecessor } = await import("./admission-rows.mjs");
	const row = JSON.parse(a.row);
	const dir = join(a.stage, `v${a.version}`);
	const sumsSha256 = a["sums-sha256"];
	const readJson = (file) =>
		file ? JSON.parse(readFileSync(file, "utf8")) : null;
	modeFor(
		predecessor({
			owner: row.owner,
			channel: a.channel,
			lineage: readJson(a.lineage),
			published: readJson(a.published) ?? [],
		}),
	);
	const { assets } = checkStaged({
		dir,
		sumsText: readFileSync(join(dir, "SHA256SUMS"), "utf8"),
		sumsSha256,
		files: row.artifacts,
	});
	const scratch = mkdtempSync(join(tmpdir(), "admission-row-"));
	const ctx = {
		row,
		owner: row.owner,
		dir,
		stage: a.stage,
		version: a.version,
		scratch,
		launcher: a.launcher,
		legacyHome: a["legacy-home"],
		screenshots: a.screenshots,
		env: { ...process.env },
	};
	const checks = { install: "fail", boot: "not-run", nm01: "not-run" };
	const step = async (name, fn) => {
		try {
			const value = await fn();
			checks[name] = "pass";
			return value;
		} catch (error) {
			console.error(`FAIL ${name}: ${error.message}`);
			checks[name] = "fail";
			return null;
		}
	};
	const installed = await step("install", () => install(ctx));
	if (installed) {
		const apps = [installed].flat();
		await step("boot", async () => {
			for (const app of apps) await boot(app, ctx);
		});
		await step("nm01", async () => {
			for (const app of apps) await nm01(app, ctx);
		});
	}
	// A digest-mismatch rehearsal reports the empty file's digest for its first asset (#1468).
	const { FAULT_ROW } = await import("./admission-rows.mjs");
	const faulted =
		a.fault === "digest-mismatch" &&
		row.id === FAULT_ROW &&
		a.tag.startsWith("rehearsal-") &&
		row.artifacts.length
			? { ...assets, [row.artifacts[0]]: EMPTY_SHA256 }
			: assets;
	const result = rowResult({
		row,
		channel: a.channel,
		tag: a.tag,
		version: a.version,
		sumsSha256,
		assets: faulted,
		checks,
		run: {
			id: process.env.GITHUB_RUN_ID ?? "local",
			attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? 1),
		},
	});
	writeFileSync(a.out, `${JSON.stringify(result, null, 2)}\n`);
	console.log(`row ${row.id} passed: ${JSON.stringify(checks)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [command, ...rest] = process.argv.slice(2);
	const { values } = parseArgs({
		args: rest,
		options: Object.fromEntries(
			[
				"row",
				"channel",
				"tag",
				"version",
				"sums-sha256",
				"stage",
				"legacy-home",
				"launcher",
				"lineage",
				"published",
				"fault",
				"out",
				"screenshots",
			].map((k) => [k, { type: "string" }]),
		),
	});
	if (command !== "run") {
		console.error(
			"admission-row: usage: admission-row.mjs run --row <json> ... (see the file's header)",
		);
		process.exit(2);
	}
	run(values).catch((error) => {
		console.error(`admission-row: ${error.message}`);
		process.exit(1);
	});
}
