#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The release gate's side checks (#673), scripted: what the walk proved by hand
 * in a second terminal. Each check gets its own throwaway HOME, workspace and
 * port, an agent-free PATH, and a minimal env (no keys or logins leak in).
 *
 *   telemetry  a TTY `pl up` with no choice says how to choose and sends
 *              nothing; after choosing on, PRISMALENS_TELEMETRY=off,
 *              the opt-in itself sends `install_active` (build, run_mode,
 *              UTC-midnight timestamp); PRISMALENS_TELEMETRY=off,
 *              DO_NOT_TRACK=1, CI=1 and --telemetry=off each send nothing; the
 *              next plain start the same day sends no second one.
 *   update     no line until the newer release's SHA256SUMS exists; then the
 *              next TTY start prints `Run: pl upgrade` without asking again;
 *              non-TTY, CI, DO_NOT_TRACK and PRISMALENS_UPDATE_CHECK=off hide it.
 *   lock       a second `pl up` on the workspace is refused naming the holder's
 *              pid and port; SIGTERM exits 143 and removes the lock; the next
 *              boot takes it fresh.
 *   reset      reset-data cannot erase an admitted thread
 *              (fake ACP agent holds the run), and the end state is empty.
 *   hosts      a Host off the allowlist is refused with the
 *              PRISMALENS_ALLOWED_HOSTS line; an IP literal pairs.
 *   upgrade    Verdaccio serves the tarball and a next-patch copy; `pl upgrade
 *              --version` installs it through npm, `pl --version` then names it,
 *              and an older version is refused.
 *   rollback   (Linux) a next-patch copy that exits on `up`; `pl upgrade
 *              --trial-seconds 60` under `pl service` rolls back and the reason
 *              holds no token. Needs a systemd user manager and no loaded
 *              prismalens.service, else SKIP. The unit stays in the sandbox,
 *              linked from $XDG_RUNTIME_DIR, memory-capped.
 *   optout     (Linux) `pl service install` under DO_NOT_TRACK=1 keeps it in
 *              the unit and sends nothing; after a Settings opt-out and
 *              `pl service restart`, saving a git host token sends nothing,
 *              though it sends integration_configured when on (#1243).
 *
 * PostHog and the GitHub releases endpoint are never reached: a preload
 * (NODE_OPTIONS=--import) points fetch() for those hosts at a local stub,
 * since neither URL has an env override.
 *
 * `pl` is the npm launcher, installed from its packed tarball, running this runner's archive of the
 * tarball from a local release mirror (#717).
 *
 * Runs on Linux, macOS and Windows (#920). A terminal is a pseudo-terminal from
 * @lydell/node-pty; `pl` is started as `node <bin>` so no .cmd shim is involved; the
 * agent-free PATH is built per OS (scripts/lib/gate-portable.mjs). `rollback` needs
 * systemd and is reported N/A elsewhere; `lock` on Windows ends the holder outright,
 * since Windows has no SIGTERM, and expects the next boot to take the stale lock.
 *
 * Usage: gate-side-checks.mjs [--tarball <path> | --archive <path> [--launcher <path>]] [--only telemetry,lock,...] [--no-skip]
 *   With neither, packs the built CLI (`pack-cli.mjs --skip-build`). --archive: a release's own
 *   archive for this OS, served as it is (a draft's, before it is public); --launcher: the pinned
 *   launcher packed once for that release, installed instead of one packed here (#1154).
 *   --no-skip makes a SKIP a failure: the CI jobs on all three OSes pass it.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import http from "node:http";
import { hostname, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { spawnSync as crossSpawnSync } from "cross-spawn";
import { installFakeAgent } from "./fakes/fake-acp-agent.mjs";
import {
	baseEnv,
	checksFor,
	homeDirs,
	killTree,
	NOT_APPLICABLE,
	notApplicable,
	resolveOnPath,
	systemDirs,
	unsafePathError,
} from "./lib/gate-portable.mjs";
import { isolateService, UNIT } from "./lib/gate-service-sandbox.mjs";
import {
	archiveVersion,
	assertPinnedArchive,
	launcherPins,
	prepareLauncher,
	tarballVersion,
	warmLauncher,
} from "./lib/launcher-mirror.mjs";
import { freePort, startLocalRegistry } from "./lib/local-registry.mjs";
import { installWithRetry } from "./lib/npm-install-retry.mjs";
import { THREAD_RECORDS_PATH, threadPath } from "./lib/thread-paths.mjs";

// pnpm's npm_config_* would reach the npm we spawn as unknown-config warnings.
const CLEAN_ENV = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)),
);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const READY_MS = 120_000;
const AGENT_BINARIES = [
	"opencode",
	"claude",
	"claude-agent-acp",
	"codex",
	"codex-acp",
	"gemini",
	"cursor-agent",
];
const NOTICE = /Usage counts are off until you choose/;
const READY = /It works once, for 15 minutes|Once it is listening/;

const WIN = process.platform === "win32";
const { values: opts } = parseArgs({
	options: {
		tarball: { type: "string" },
		archive: { type: "string" },
		launcher: { type: "string" },
		only: { type: "string" },
		"no-skip": { type: "boolean" },
		help: { type: "boolean", short: "h" },
	},
});
if (opts.help) {
	console.log(`Usage: gate-side-checks.mjs [--tarball <path> | --archive <path> [--launcher <path>]] [--only telemetry,update,lock,reset,hosts,upgrade,rollback,optout] [--no-skip]
  With neither, packs the built CLI (pack-cli.mjs --skip-build).
  --archive is a release's own archive for this OS; --launcher the launcher pinned to that release.
  --no-skip fails the run when a check SKIPs. rollback and optout are N/A off Linux.`);
	process.exit(0);
}

let root;
const procs = new Set();
const results = [];

class Skip extends Error {}
const log = (msg) => console.log(`[gate] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function assert(cond, msg) {
	if (!cond) throw new Error(msg);
}

// ---------- setup: tarball, install, stub, preload ----------

/** The app the checks run, `{ tgz }` or a release's own `{ archive }`, and its version. */
function appSource() {
	if (opts.archive) {
		if (opts.tarball) throw new Error("--archive and --tarball are exclusive");
		const archive = resolve(opts.archive);
		const version = archiveVersion(archive);
		if (opts.launcher)
			assertPinnedArchive(launcherPins(resolve(opts.launcher)), archive);
		return { source: { archive }, version };
	}
	if (opts.launcher) throw new Error("--launcher goes with --archive");
	const tgz = findOrPackTarball();
	return { source: { tgz }, version: tarballVersion(tgz) };
}

function findOrPackTarball() {
	if (opts.tarball) return resolve(opts.tarball);
	const out = join(root, "pack");
	log("packing the built CLI (pack-cli.mjs --skip-build)");
	execFileSync(
		"node",
		[join(ROOT, "scripts", "pack-cli.mjs"), "--skip-build", "--out", out],
		{ cwd: ROOT, env: CLEAN_ENV, stdio: ["ignore", "ignore", "inherit"] },
	);
	const found = readdirSync(out).find((f) => f.endsWith(".tgz"));
	if (!found) throw new Error(`no tarball produced in ${out}`);
	return join(out, found);
}

/** cross-spawn 8 throws a path-less error for an npm shim with ^ or % in its path; say which PATH entry. */
function spawnNpmSync(command, args, options) {
	try {
		return crossSpawnSync(command, args, options);
	} catch (err) {
		throw unsafePathError(err, command, options.env ?? process.env) ?? err;
	}
}

/** npm through cross-spawn, which finds `npm.cmd` on Windows; throws on a failed exit. */
function npm(args, { env = CLEAN_ENV, cwd, capture = false } = {}) {
	const r = spawnNpmSync("npm", args, {
		env,
		cwd,
		encoding: "utf8",
		stdio: ["ignore", capture ? "pipe" : "ignore", "inherit"],
	});
	if (r.error) throw r.error;
	if (r.status !== 0)
		throw new Error(`npm ${args.join(" ")} exited ${r.status}`);
	return r.stdout ?? "";
}

function npmInstall(prefix, spec, extraEnv = {}) {
	installWithRetry(
		"npm",
		[
			"install",
			"--prefix",
			prefix,
			"--no-audit",
			"--no-fund",
			"--loglevel=error",
			spec,
		],
		{
			stdout: "ignore",
			run: spawnNpmSync,
			env: { ...CLEAN_ENV, ...extraEnv },
		},
	);
}

/** `node <bin>` for an installed prismalens package: no `.cmd` shim or shebang between us and the CLI. */
function cliOf(pkgDir) {
	const manifest = JSON.parse(
		readFileSync(join(pkgDir, "package.json"), "utf8"),
	);
	const rel = typeof manifest.bin === "string" ? manifest.bin : manifest.bin.pl;
	const file = join(pkgDir, rel);
	assert(existsSync(file), `pl is not at ${file}`);
	return [process.execPath, file];
}

/** Records PostHog captures and answers the GitHub release HEADs the update check makes. */
function startStub() {
	const state = {
		captures: [],
		githubHits: [],
		latest: null,
		sumsReady: false,
	};
	const server = http.createServer((req, res) => {
		let body = "";
		req.on("data", (d) => {
			body += d;
		});
		req.on("end", () => {
			if (req.url.startsWith("/posthog/")) {
				try {
					state.captures.push(JSON.parse(body));
				} catch {
					state.captures.push({ raw: body });
				}
				res.writeHead(200, { "content-type": "application/json" });
				res.end('{"status":"Ok"}');
				return;
			}
			if (req.url.startsWith("/github/")) {
				state.githubHits.push(req.url);
				if (req.url.endsWith("/releases/latest") && state.latest) {
					res.writeHead(302, {
						location: `https://github.com/prismalens/prismalens/releases/tag/v${state.latest}`,
					});
					res.end();
					return;
				}
				if (req.url.endsWith("/SHA256SUMS") && state.sumsReady) {
					res.writeHead(302, { location: "https://example.invalid/sums" });
					res.end();
					return;
				}
			}
			res.writeHead(404);
			res.end();
		});
	});
	return new Promise((r) =>
		server.listen(0, "127.0.0.1", () =>
			r({ server, state, url: `http://127.0.0.1:${server.address().port}` }),
		),
	);
}

function writePreload() {
	const file = join(root, "gate-preload.mjs");
	writeFileSync(
		file,
		`const stub = process.env.GATE_STUB_URL;
if (stub) {
	const real = globalThis.fetch;
	globalThis.fetch = (input, init) => {
		const raw = typeof input === "string" || input instanceof URL ? String(input) : input.url;
		const url = new URL(raw);
		if (url.hostname.endsWith("posthog.com")) return real(stub + "/posthog" + url.pathname, init);
		if (url.hostname === "github.com" && url.pathname.startsWith("/prismalens/prismalens/releases"))
			return real(stub + "/github" + url.pathname, init);
		return real(input, init);
	};
}
`,
	);
	return pathToFileURL(file).href;
}

// ---------- per-check sandbox ----------

let ctx;

/** Throwaway HOME, workspace and agent-free PATH; a minimal env so no login or key leaks in. */
async function sandbox(name, { fakeAgent } = {}) {
	const dir = join(root, name);
	const tools = join(dir, "tools");
	const home = join(dir, "home");
	const env = baseEnv({ home, tmp: join(dir, "tmp") });
	for (const d of [...homeDirs(env), tools]) mkdirSync(d, { recursive: true });
	const git = resolveOnPath("git", process.env.PATH ?? "");
	if (!git) throw new Error("git is not on PATH");
	// POSIX finds node, npm and git through sh shims in `tools`. Windows gets node.exe itself and an
	// npm.cmd shim there, and finds git where it lives.
	if (WIN) {
		const nodeDir = dirname(process.execPath);
		copyFileSync(process.execPath, join(tools, "node.exe"));
		writeFileSync(
			join(tools, "npm.cmd"),
			[
				"@echo off",
				`call "${join(nodeDir, "npm.cmd")}" %*`,
				"exit /b %ERRORLEVEL%",
				"",
			].join("\r\n"),
		);
	} else
		for (const tool of ["node", "npm", "git"]) {
			const target =
				tool === "node"
					? process.execPath
					: resolveOnPath(tool, process.env.PATH ?? "");
			if (!target) throw new Error(`${tool} is not on PATH`);
			writeFileSync(
				join(tools, tool),
				`#!/bin/sh
exec "${target}" "$@"
`,
				{
					mode: 0o755,
				},
			);
		}
	const stateDir = join(dir, "fake-agent-state");
	if (fakeAgent) installFakeAgent(tools, { session: fakeAgent, stateDir });
	const system = systemDirs(process.platform, process.env, { git });
	const leaked = AGENT_BINARIES.filter(
		(b) => resolveOnPath(b, system.join(delimiter)) !== null,
	);
	if (leaked.length)
		throw new Error(`agent binaries on the system PATH: ${leaked}`);
	Object.assign(env, {
		PATH: [tools, ...system].join(delimiter),
		NODE_OPTIONS: `--import=${ctx.preload}`,
		GATE_STUB_URL: ctx.stub.url,
		PRISMALENS_HOST: "127.0.0.1",
		// Captures go to the stub; if one ever leaked, it would count as internal (#1021).
		PRISMALENS_TELEMETRY: "internal",
		...ctx.launcherEnv,
	});
	return {
		dir,
		env,
		stateDir,
		workspace: join(dir, "workspace"),
		port: await freePort(),
	};
}

/** `pl up` in its own process group; `tty` gives it a pseudo-terminal, as a person's shell would. */
function up(sb, { tty = false, env = {}, args = [], port = sb.port } = {}) {
	const argv = [
		...ctx.cli,
		"up",
		"--port",
		String(port),
		"--home",
		sb.workspace,
		"--no-open",
		...args,
	];
	const childEnv = { ...sb.env, ...env };
	let out = "";
	let finished = false;
	let pid;
	let kill;
	let exited;
	if (tty) {
		const term = ctx.ptySpawn(argv[0], argv.slice(1), {
			name: "xterm-256color",
			cols: 120,
			rows: 30,
			cwd: sb.dir,
			env: childEnv,
		});
		term.onData((d) => {
			out += d;
		});
		pid = term.pid;
		kill = () => term.kill();
		exited = new Promise((r) =>
			term.onExit(({ exitCode, signal }) =>
				r({ code: exitCode, signal: signal ? "SIGNAL" : null }),
			),
		);
	} else {
		const child = spawn(argv[0], argv.slice(1), {
			env: childEnv,
			detached: !WIN,
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		for (const stream of [child.stdout, child.stderr])
			stream.on("data", (d) => {
				out += d;
			});
		pid = child.pid;
		kill = () => child.kill();
		exited = new Promise((r) =>
			child.on("exit", (code, signal) => r({ code, signal })),
		);
	}
	exited.then(() => {
		finished = true;
	});
	const handle = {
		pid,
		base: `http://127.0.0.1:${port}`,
		exited,
		isDone: () => finished,
		out: () => stripVTControlCharacters(out).replaceAll("\r", ""),
		async waitFor(pattern, ms = READY_MS) {
			const end = Date.now() + ms;
			while (Date.now() < end) {
				if (pattern.test(handle.out())) return true;
				if (finished) return pattern.test(handle.out());
				await sleep(250);
			}
			return false;
		},
		async ready() {
			if (!(await handle.waitFor(READY))) {
				throw new Error(
					`pl up not ready: ${handle.out().slice(-1500) || "(no output)"}`,
				);
			}
			// The usage-data and update lines print right after the startup link.
			await sleep(1500);
		},
		async stop(signal = "SIGTERM") {
			if (finished) return exited;
			killTree(pid, signal);
			// POSIX: the group signal already reached pl up; a second one would force its exit.
			if (WIN) kill();
			const done = await Promise.race([exited, sleep(30_000).then(() => null)]);
			if (done) return done;
			killTree(pid, "SIGKILL");
			return exited;
		},
	};
	procs.add(handle);
	exited.then(() => procs.delete(handle));
	return handle;
}

/**
 * A kill at `timeoutMs` reports as `code: "timeout"`, not exit 1 (#927). The timeout ends the
 * whole tree: `pl upgrade` on Windows leaves `cmd /c npm install` behind otherwise.
 */
function run(file, args, env, timeoutMs = 120_000) {
	return new Promise((r) => {
		let timedOut = false;
		const child = execFile(
			file,
			args,
			{ env, detached: !WIN },
			(error, stdout, stderr) => {
				clearTimeout(timer);
				r({
					code: timedOut ? "timeout" : error ? (error.code ?? 1) : 0,
					out: stripVTControlCharacters(`${stdout}${stderr}`),
				});
			},
		);
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child.pid, "SIGKILL");
		}, timeoutMs);
	});
}

/** The installed `pl` (or `cli`, another install's) as `node <bin> ...args`. */
function runPl(args, env, cli = ctx.cli, timeoutMs) {
	return run(cli[0], [...cli.slice(1), ...args], env, timeoutMs);
}

/** A global install of the packed tree on a hosted Windows runner can pass 2 minutes (#927). */
const NPM_INSTALL_MS = 600_000;

/** `pl pair --operator`, then POST /api/pairing/redeem: the cookie a browser would get. */
async function pairOperator(sb, base, address) {
	const args = ["pair", "--operator", "--home", sb.workspace];
	if (address) args.push("--address", address);
	const { code, out } = await runPl(args, sb.env);
	const token = out.match(/\/pair#([^\s#]+)/)?.[1];
	assert(code === 0 && token, `pl pair --operator failed (${code}): ${out}`);
	const res = await fetch(`${base}/api/pairing/redeem`, {
		method: "POST",
		headers: { "content-type": "application/json", origin: base },
		body: JSON.stringify({ token, name: "gate side checks" }),
		signal: AbortSignal.timeout(10_000),
	});
	const cookie = (res.headers.getSetCookie?.() ?? [])
		.find((c) => c.startsWith("prismalens.device."))
		?.split(";")[0];
	assert(res.status === 200 && cookie, `redeem returned ${res.status}`);
	return cookie;
}

function api(base, cookie) {
	return async (path, init = {}) => {
		const res = await fetch(base + path, {
			...init,
			signal: AbortSignal.timeout(15_000),
			headers: {
				"content-type": "application/json",
				origin: base,
				cookie,
				...(init.headers ?? {}),
			},
		});
		const text = await res.text();
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			body = text;
		}
		return { status: res.status, body };
	};
}

/** Raw HTTP so the Host header is ours; fetch() will not set it. */
function rawPost(address, port, host, path, body) {
	return new Promise((r, reject) => {
		const req = http.request(
			{
				host: address,
				port,
				path,
				method: "POST",
				headers: { host, "content-type": "application/json" },
			},
			(res) => {
				let text = "";
				res.on("data", (d) => {
					text += d;
				});
				res.on("end", () => r({ status: res.statusCode, text }));
			},
		);
		req.on("error", reject);
		req.end(JSON.stringify(body));
	});
}

// ---------- checks ----------

/** Answers the usage-data choice "on" through the owner's API, as the Inbox row would. */
async function chooseOn(base, sb, { enabled = true } = {}) {
	const call = api(base, await pairOperator(sb, base));
	const on = await call("/api/settings/telemetry", {
		method: "PUT",
		body: JSON.stringify({ choice: "on" }),
	});
	assert(
		on.status === 200 &&
			on.body?.choice === "on" &&
			on.body?.enabled === enabled,
		`PUT telemetry on: ${on.status} ${JSON.stringify(on.body).slice(0, 200)}`,
	);
	return call;
}

/**
 * The app's `build` for a version: a pre-release such as 0.6.0-nightly.* counts as dev
 * (telemetry.service.ts `build`, #1021), so only a stable candidate sends `release`.
 */
export function expectedBuild(version) {
	return /^\d+\.\d+\.\d+$/.test(version) ? "release" : "dev";
}

/** The `install_active` an npm install of `version` sends on opting in; throws on the first mismatch. */
export function checkInstallActive(active, version) {
	const p = active.properties ?? {};
	const want = expectedBuild(version);
	assert(p.build === want, `install_active build=${p.build}, not ${want}`);
	assert(
		/^internal-/.test(active.distinct_id ?? ""),
		`install_active distinct_id=${active.distinct_id}`,
	);
	assert(p.run_mode === "npm", `install_active run_mode=${p.run_mode}`);
	assert(
		/T00:00:00\.000Z$/.test(active.timestamp ?? ""),
		`install_active timestamp=${active.timestamp}`,
	);
}

async function checkTelemetry() {
	const sb = await sandbox("telemetry");
	const env = { PRISMALENS_UPDATE_CHECK: "off" };
	const sent = () => ctx.stub.state.captures.length;
	const before = sent();

	const first = up(sb, { tty: true, env });
	await first.ready();
	assert(NOTICE.test(first.out()), "first TTY start did not say how to choose");
	await sleep(2000);
	assert(sent() === before, `first start sent ${sent() - before} event(s)`);
	const call = await chooseOn(first.base, sb);
	// Opting in reports the day's activity at once, not at the next boot.
	let active;
	for (let i = 0; i < 40 && !active; i++) {
		active = ctx.stub.state.captures
			.slice(before)
			.find((c) => c.event === "install_active");
		if (!active) await sleep(250);
	}
	assert(active, "choosing on sent no install_active");
	checkInstallActive(active, ctx.version);
	const settings = await call("/api/settings/telemetry");
	const recent = (settings.body?.recentlySent ?? []).map(
		(e) => e.payload?.event,
	);
	assert(
		recent.includes("install_active"),
		`Recently sent lacks install_active: ${JSON.stringify(recent)}`,
	);
	await sleep(1000);
	await first.stop();
	const chosen = sent();

	const overrides = [
		["PRISMALENS_TELEMETRY=off", { PRISMALENS_TELEMETRY: "off" }, []],
		["DO_NOT_TRACK=1", { DO_NOT_TRACK: "1" }, []],
		["CI=1", { CI: "1" }, []],
		["--telemetry=off", {}, ["--telemetry", "off"]],
	];
	for (const [label, extra, args] of overrides) {
		const o = up(sb, { tty: true, env: { ...env, ...extra }, args });
		await o.ready();
		await sleep(2000);
		assert(sent() === chosen, `${label} start still sent an event`);
		assert(!NOTICE.test(o.out()), `${label} start printed the choice line`);
		await o.stop();
	}

	const next = up(sb, { tty: true, env });
	await next.ready();
	await sleep(2000);
	const again = ctx.stub.state.captures
		.slice(chosen)
		.filter((c) => c.event === "install_active").length;
	assert(again === 0, `the same day's next start sent install_active again`);
	assert(
		!NOTICE.test(next.out()),
		"a start after choosing printed the choice line",
	);
	await next.stop();
	return `choice line on 1st start, 0 sent; choosing on sent install_active (build=${active.properties.build}, run_mode=npm, internal- id, ts=${active.timestamp}) and Recently sent shows it; 4 overrides sent 0; next start that day sent no second one`;
}

async function checkUpdate() {
	const sb = await sandbox("update");
	const cache = join(sb.workspace, "cache", "update", "check.json");
	// The runtime is cached, so no mirror: readiness is asked of the stubbed GitHub (#717).
	const env = { PRISMALENS_TELEMETRY: "off", PRISMALENS_RELEASE_BASE_URL: "" };
	const LINE =
		/prismalens 9\.9\.9 is available \(you have [^)]+\)\. Run: pl upgrade/;
	const stub = ctx.stub.state;
	stub.latest = "9.9.9";
	stub.sumsReady = false;
	const firstHit = stub.githubHits.length;
	try {
		const notReady = up(sb, { tty: true, env });
		await notReady.ready();
		await sleep(2000);
		for (let i = 0; i < 40 && !existsSync(cache); i++) await sleep(250);
		await notReady.stop();
		const held = JSON.parse(readFileSync(cache, "utf8"));
		assert(
			held.latest === null && held.recheckAt,
			`SHA256SUMS missing, yet cache learned ${JSON.stringify(held)}; stub hits ${JSON.stringify(stub.githubHits.slice(firstHit))}; pl up output: ${notReady.out().slice(-1500)}`,
		);

		stub.sumsReady = true;
		rmSync(cache);
		const learn = up(sb, { tty: true, env });
		await learn.ready();
		for (let i = 0; i < 40 && !existsSync(cache); i++) await sleep(250);
		await learn.stop();
		assert(!LINE.test(learn.out()), "a cold cache printed the line");
		assert(
			JSON.parse(readFileSync(cache, "utf8")).latest === "9.9.9",
			"the cache did not learn 9.9.9",
		);

		const hits = stub.githubHits.length;
		const shows = up(sb, { tty: true, env });
		await shows.ready();
		await shows.stop();
		assert(
			LINE.test(shows.out()),
			`no update line: ${shows.out().slice(-600)}`,
		);
		assert(stub.githubHits.length === hits, "a fresh cache asked again");

		const hidden = [
			["non-TTY", false, {}],
			["CI=1", true, { CI: "1" }],
			["DO_NOT_TRACK=1", true, { DO_NOT_TRACK: "1" }],
			["PRISMALENS_UPDATE_CHECK=off", true, { PRISMALENS_UPDATE_CHECK: "off" }],
		];
		for (const [label, tty, extra] of hidden) {
			const p = up(sb, { tty, env: { ...env, ...extra } });
			await p.ready();
			await p.stop();
			assert(!LINE.test(p.out()), `${label} still printed the update line`);
		}
		return `held until SHA256SUMS existed; then "${shows.out().match(LINE)[0]}"; no re-ask inside 24 h; hidden under non-TTY, CI, DO_NOT_TRACK, PRISMALENS_UPDATE_CHECK=off`;
	} finally {
		stub.latest = null;
		stub.sumsReady = false;
	}
}

async function checkLock() {
	const sb = await sandbox("lock");
	const env = { PRISMALENS_TELEMETRY: "off", PRISMALENS_UPDATE_CHECK: "off" };
	const lockFile = join(sb.workspace, "run", "prismalens.lock");
	const holder = up(sb, { env });
	await holder.ready();
	const holderPid = JSON.parse(readFileSync(lockFile, "utf8")).pid;

	const second = up(sb, { env, port: await freePort() });
	const { code } = await Promise.race([
		second.exited,
		sleep(60_000).then(() => ({ code: "timeout" })),
	]);
	await second.stop("SIGKILL");
	const refusal = second.out();
	assert(code !== 0 && code !== "timeout", `second pl up exit ${code}`);
	assert(
		refusal.includes(`pid ${holderPid}`) && refusal.includes(`port ${sb.port}`),
		`refusal does not name pid ${holderPid} port ${sb.port}: ${refusal.slice(-600)}`,
	);

	const stopped = await holder.stop("SIGTERM");
	// Windows has no SIGTERM: the holder is ended outright, so its lock is stale for the next boot.
	if (!WIN) {
		// Nest re-raises the signal after its shutdown hooks, so a shell reads 128+15.
		const exit143 = stopped.code === 143 || stopped.signal === "SIGTERM";
		assert(exit143, `SIGTERM exit ${JSON.stringify(stopped)}`);
		assert(!existsSync(lockFile), "lock file left after SIGTERM");
	}

	const next = up(sb, { env });
	await next.ready();
	const owner = JSON.parse(readFileSync(lockFile, "utf8"));
	assert(owner.pid !== holderPid, "next boot still shows the old pid");
	if (!WIN)
		assert(!/stale/i.test(next.out()), "next boot reclaimed a stale lock");
	await next.stop();
	const line = refusal
		.split("\n")
		.find((l) => l.includes("Another PrismaLens process"))
		?.trim();
	return WIN
		? `refused: "${line?.slice(0, 110)}…"; holder ended (no SIGTERM on Windows); next boot took the stale lock (pid ${holderPid} -> ${owner.pid})`
		: `refused: "${line?.slice(0, 110)}…"; SIGTERM exit 143, lock removed; next boot took a free lock`;
}

async function checkReset() {
	const sb = await sandbox("reset", { fakeAgent: "live" });
	const env = {
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
		PRISMALENS_HARNESS: "opencode",
		PRISMALENS_PLACEMENT: "server",
	};
	const p = up(sb, { env });
	// A bare "fetch failed" says nothing: name the socket error and what the server printed (#885).
	try {
		await p.ready();
		const call = api(p.base, await pairOperator(sb, p.base));
		const reset = () =>
			call("/api/settings/danger/reset-data", {
				method: "POST",
				body: JSON.stringify({ confirmation: "RESET" }),
			});
		const start = (text) =>
			call("/api/threads", {
				method: "POST",
				body: JSON.stringify({ text, subject: { kind: "none" } }),
			});
		const readThread = async (id) => {
			assert(
				typeof id === "string" && id.length > 0,
				"start returned no thread ID",
			);
			const row = await call("/api" + threadPath(id));
			assert(
				row.status === 200 && row.body?.id === id,
				"lost admitted thread " + id,
			);
			return row.body;
		};
		const settle = async (investigationId) => {
			await call(`/api${threadPath(investigationId)}/cancel`, {
				method: "POST",
				body: "{}",
			});
			for (let i = 0; i < 120; i++) {
				const thread = await readThread(investigationId);
				if (
					!["queued", "running", "pending"].includes(
						thread.status.toLowerCase(),
					)
				)
					return;
				await sleep(500);
			}
			throw new Error(`run ${investigationId} never left running`);
		};

		const started = await start("gate reset: held run");
		assert(
			started.status < 300,
			`start ${started.status}: ${JSON.stringify(started.body).slice(0, 300)}`,
		);
		const refused = await reset();
		assert(
			refused.status === 409 &&
				/queued or running/.test(JSON.stringify(refused.body)),
			`reset during a run: ${refused.status} ${JSON.stringify(refused.body).slice(0, 300)}`,
		);
		await readThread(started.body.investigationId);
		await settle(started.body.investigationId);

		const outcomes = [];
		// Staggered so both orders occur: a negative delay holds the reset back, a positive one the run.
		const delays = [-40, -10, -2, 0, 2, 10];
		for (const [round, delay] of delays.entries()) {
			const [rst, inv] = await Promise.all([
				sleep(Math.max(0, -delay)).then(reset),
				sleep(Math.max(0, delay)).then(() =>
					start("gate reset: race " + round),
				),
			]);
			assert(
				inv.status < 500 && rst.status < 500,
				`5xx in race: ${inv.status}/${rst.status}`,
			);
			const ran = inv.status < 300;
			const wiped = rst.status < 300;
			assert(
				ran || wiped,
				`race round ${round}: investigate ${inv.status}, reset ${rst.status}`,
			);
			// Reset may finish before admission. Both may succeed only if the new thread survives.
			if (ran && wiped) await readThread(inv.body.investigationId);
			outcomes.push(
				ran
					? wiped
						? "run after reset"
						: "run won"
					: "reset won (run " + inv.status + ")",
			);
			if (ran) await settle(inv.body.investigationId);
		}
		const final = await reset();
		assert(final.status === 200, `final reset ${final.status}`);
		const list = async (path) => {
			const page = await call(path);
			assert(
				page.status === 200 && Array.isArray(page.body?.data),
				"expected a page at " + path,
			);
			return page.body.data;
		};
		const investigations = await list("/api" + THREAD_RECORDS_PATH);
		assert(
			investigations.length === 0,
			`not clean: ${investigations.length} investigations`,
		);
		await p.stop();
		return `reset during a running run → 409 "queued or running", thread kept; ${delays.length} races (${outcomes.join(", ")}), no 5xx, no admitted thread lost; final reset leaves 0 runs`;
	} catch (err) {
		const code = err?.cause?.code ? ` (${err.cause.code})` : "";
		throw new Error(
			`${err.message}${code}; server ${p.isDone() ? "had exited" : "still running"}; output tail:
${p.out().slice(-1500)}`,
			{ cause: err },
		);
	}
}

async function checkHosts() {
	const sb = await sandbox("hosts");
	const env = { PRISMALENS_TELEMETRY: "off", PRISMALENS_UPDATE_CHECK: "off" };
	// A name that resolves to a loopback address other than "localhost" exercises the CLI's refusal.
	const name = hostname().toLowerCase();
	const addr = await lookup(name, { family: 4 }).catch(() => null);
	const bindHost = addr?.address?.startsWith("127.")
		? addr.address
		: "127.0.0.1";
	const p = up(sb, { env, args: ["--host", bindHost] });
	await p.ready();

	const evil = await rawPost(
		bindHost,
		sb.port,
		`gate-unlisted.invalid:${sb.port}`,
		"/api/pairing/redeem",
		{
			token: "x",
		},
	);
	assert(
		evil.status === 403 && evil.text.includes("PRISMALENS_ALLOWED_HOSTS"),
		`unlisted Host: ${evil.status} ${evil.text.slice(0, 200)}`,
	);
	const ip = await rawPost(
		bindHost,
		sb.port,
		`${bindHost}:${sb.port}`,
		"/api/pairing/redeem",
		{
			token: "x",
		},
	);
	assert(
		ip.status !== 403,
		`IP-literal Host refused: ${ip.text.slice(0, 200)}`,
	);

	let cli = "CLI half skipped: the hostname does not resolve to loopback";
	if (bindHost !== "127.0.0.1") {
		const r = await runPl(
			[
				"pair",
				"--operator",
				"--home",
				sb.workspace,
				"--address",
				`http://${name}:${sb.port}`,
			],
			sb.env,
		);
		assert(
			r.code !== 0 && r.out.includes(`PRISMALENS_ALLOWED_HOSTS=${name}`),
			`pl pair --address ${name}: ${r.code} ${r.out.slice(-400)}`,
		);
		cli = `pl pair --address http://${name}:… refused with "PRISMALENS_ALLOWED_HOSTS=${name}"`;
	}
	const origin = `http://${bindHost}:${sb.port}`;
	await pairOperator(sb, origin, origin);
	await p.stop();
	return `Host gate-unlisted.invalid → 403 naming PRISMALENS_ALLOWED_HOSTS; ${cli}; IP literal ${bindHost} paired (redeem 200)`;
}

/** npm's verbose log without its per-package cache and fetch lines, tail only. */
const quiet = (text, n) =>
	text
		.split("\n")
		.filter((l) => !/ http (cache|fetch) /.test(l))
		.join("\n")
		.slice(-n);

/** `prefix` is an npm global prefix; the package sits under it differently per OS. */
const globalPackageDir = (prefix) =>
	WIN
		? join(prefix, "node_modules", "prismalens")
		: join(prefix, "lib", "node_modules", "prismalens");

/** A local registry serving the tarball, and the env that points npm and `pl upgrade` at it. */
async function startRegistry(sb) {
	const registry = await startLocalRegistry({ dir: sb.dir, env: CLEAN_ENV });
	procs.add({ pid: registry.pid });
	const prefix = join(sb.dir, "prefix");
	return {
		prefix,
		npmEnv: {
			...sb.env,
			NPM_CONFIG_USERCONFIG: registry.npmrc,
			NPM_CONFIG_REGISTRY: registry.registry,
			NPM_CONFIG_PREFIX: prefix,
		},
	};
}

/**
 * Publishes the launcher at the tarball's version and at the next patch, with this runner's archive
 * of each in a mirror of its own. With `broken`, the next archive's app prints its version and
 * refuses to start `up`, leaking a pairing token in its reason.
 */
export function nextPatch(version) {
	const [ma, mi, pa] = version.split("-")[0].split(".").map(Number);
	return `${ma}.${mi}.${pa + 1}`;
}

function publishCopies(sb, npmEnv, { broken, token = "G".repeat(43) }) {
	const current = ctx.version;
	const next = nextPatch(current);
	const refuseUp = `if (process.argv.includes("up")) {
	console.log("Open: http://127.0.0.1:1/pair#${token}");
	console.error("error: gate-side-checks fake ${next} refuses to start token=${token}");
	process.exit(1);
}
console.log("${next}");
`;
	const release = prepareLauncher({
		...ctx.source,
		work: join(sb.dir, "release"),
		releases: [
			{ version: current, launcher: ctx.launcher ?? true },
			{ version: next, launcher: true, ...(broken ? { app: refuseUp } : {}) },
		],
	});
	for (const version of [current, next])
		npm(["publish", release.launchers[version], "--tag", "latest"], {
			env: npmEnv,
		});
	const launcherEnv = {
		PRISMALENS_RELEASE_BASE_URL: release.baseUrl,
		PRISMALENS_INSTALL_DIR: join(sb.dir, "launcher-cache"),
	};
	Object.assign(npmEnv, launcherEnv);
	return { current, next, token };
}

async function checkUpgrade() {
	const sb = await sandbox("upgrade");
	const { npmEnv, prefix } = await startRegistry(sb);
	const { current, next } = publishCopies(sb, npmEnv, { broken: false });
	npm(["install", "-g", `prismalens@${current}`, "--no-audit", "--no-fund"], {
		env: npmEnv,
	});
	const cli = cliOf(globalPackageDir(prefix));
	const env = {
		...npmEnv,
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
	};
	const before = await runPl(["--version"], env, cli);
	assert(before.out.includes(current), `pl --version before: ${before.out}`);
	const older = await runPl(["upgrade", "--version", "0.0.1"], env, cli);
	assert(
		older.code !== 0 && /older than/.test(older.out),
		`0.0.1 should be refused as older: ${older.code} ${older.out.slice(-300)}`,
	);
	const upgrade = await runPl(
		["upgrade", "--version", next],
		{ ...env, NPM_CONFIG_LOGLEVEL: "verbose" },
		cli,
		NPM_INSTALL_MS,
	);
	assert(
		upgrade.code !== "timeout",
		`pl upgrade --version ${next} timed out after ${NPM_INSTALL_MS / 1000}s: ${quiet(upgrade.out, 2500)}`,
	);
	if (upgrade.code !== 0) {
		const cache =
			env.npm_config_cache ??
			env.NPM_CONFIG_CACHE ??
			(WIN
				? join(env.LOCALAPPDATA ?? "", "npm-cache")
				: join(env.HOME ?? "", ".npm"));
		const logs = join(cache, "_logs");
		const latest = existsSync(logs) ? readdirSync(logs).sort().at(-1) : null;
		const debugLog = latest
			? quiet(readFileSync(join(logs, latest), "utf8"), 3500)
			: "(no npm log)";
		// What `pl upgrade` runs, run by hand in the same env, says why npm said nothing.
		const probe = WIN
			? await run(
					"cmd",
					[
						"/c",
						"npm",
						"install",
						"-g",
						`prismalens@${next}`,
						"--loglevel=verbose",
					],
					env,
					NPM_INSTALL_MS,
				)
			: { out: "" };
		assert(
			false,
			`pl upgrade --version ${next} exited ${upgrade.code}: ${quiet(upgrade.out, 2500)} | npm log: ${debugLog} | by hand: ${probe.code} ${quiet(probe.out, 2000)}`,
		);
	}
	const after = await runPl(["--version"], env, cli);
	assert(
		after.out.trim() === next,
		`pl --version after the upgrade: ${after.out.trim()}`,
	);
	return `${current} -> ${next} through npm by pl upgrade; pl --version prints ${next}; an older version is refused`;
}

/** The real systemctl, once a user manager runs and holds no prismalens.service of the operator's. */
async function userSystemd(why) {
	const sysd = await run(
		"systemctl",
		["--user", "show-environment"],
		CLEAN_ENV,
	);
	if (sysd.code !== 0)
		throw new Skip(
			`no systemd user manager (systemctl --user: ${sysd.out.trim().split("\n")[0]}); ${why} (sudo loginctl enable-linger $USER, then a login session)`,
		);
	const loaded = await run(
		"systemctl",
		["--user", "show", "-p", "LoadState", "--value", UNIT],
		CLEAN_ENV,
	);
	if (loaded.out.trim() !== "not-found")
		throw new Skip(
			`${UNIT} is ${loaded.out.trim() || "unreadable"}; refusing to replace the operator's service`,
		);
	const systemctl = resolveOnPath("systemctl", process.env.PATH ?? "");
	if (!systemctl) throw new Skip("systemctl is not on PATH");
	return systemctl;
}

async function checkRollback() {
	const systemctl = await userSystemd(
		"pl upgrade only trials and rolls back under pl service, which needs one",
	);
	const verdaccioOk = await run(
		"npx",
		["-y", "verdaccio@6", "--version"],
		CLEAN_ENV,
	);
	if (verdaccioOk.code !== 0)
		throw new Skip(`npx verdaccio unavailable: ${verdaccioOk.out.slice(-200)}`);

	const sb = await sandbox("rollback");
	const runtimeDir =
		process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
	const env = {
		...sb.env,
		XDG_RUNTIME_DIR: runtimeDir,
		DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? "",
		PRISMALENS_TELEMETRY: "off",
		PRISMALENS_UPDATE_CHECK: "off",
	};
	const { npmEnv, prefix } = await startRegistry({ ...sb, env });
	const { current, next, token } = publishCopies(sb, npmEnv, { broken: true });
	npm(["install", "-g", `prismalens@${current}`, "--no-audit", "--no-fund"], {
		env: npmEnv,
	});
	const pl = join(prefix, "bin", "pl");
	const port = await freePort();
	const service = isolateService({
		configHome: sb.env.XDG_CONFIG_HOME,
		runtimeDir,
		tools: join(sb.dir, "tools"),
		systemctl,
	});
	try {
		const inst = await run(
			pl,
			["service", "install", "--home", sb.workspace, "--port", String(port)],
			npmEnv,
		);
		assert(inst.code === 0, `pl service install: ${inst.out.slice(-400)}`);
		const upgrade = await run(
			pl,
			["upgrade", "--version", next, "--trial-seconds", "60"],
			npmEnv,
		);
		assert(
			upgrade.code !== 0,
			`upgrade to the broken ${next} succeeded: ${upgrade.out
				.split("\n")
				.filter((l) => l.trim() && !l.startsWith("npm "))
				.join(" | ")
				.slice(-600)}`,
		);
		assert(
			/didn't come up/.test(upgrade.out),
			`no rollback line: ${upgrade.out.slice(-600)}`,
		);
		const status = await run(pl, ["service", "status"], npmEnv);
		const line =
			status.out
				.split("\n")
				.find((l) => l.includes("Upgrade:"))
				?.trim() ?? "";
		assert(
			/rolled back to/.test(line),
			`service status Upgrade line: ${line || status.out.slice(-400)}`,
		);
		assert(
			!`${upgrade.out}${line}`.includes(token),
			"the reason line carries the pairing token",
		);
		const version = await run(pl, ["--version"], npmEnv);
		assert(
			version.out.includes(current),
			`pl --version after rollback: ${version.out}`,
		);
		return `${current} → ${next} rolled back; "${line.slice(0, 140)}"; no token in the reason`;
	} finally {
		await run(pl, ["service", "uninstall"], npmEnv);
		// A pl left at the broken version can't uninstall; the walk left the unit running (#673 w54).
		await run(systemctl, ["--user", "stop", UNIT], env);
		service.remove();
		await run(systemctl, ["--user", "daemon-reload"], env);
	}
}

/**
 * Opt-out under `pl service` (#1243): the unit keeps the installing shell's DO_NOT_TRACK, and a
 * Settings opt-out holds across a restart. A drop-in points the unit's fetch() at the stub.
 */
async function checkOptOut() {
	const systemctl = await userSystemd(
		"the opt-out check runs under pl service, which needs one",
	);
	const sb = await sandbox("optout");
	const runtimeDir =
		process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
	const env = {
		...sb.env,
		XDG_RUNTIME_DIR: runtimeDir,
		DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? "",
		PRISMALENS_UPDATE_CHECK: "off",
	};
	const base = `http://127.0.0.1:${sb.port}`;
	const mark = () => ctx.stub.state.captures.length;
	const since = (n) => ctx.stub.state.captures.slice(n).map((c) => c.event);
	const pl = (args, extra = {}) => runPl(args, { ...env, ...extra });
	const healthy = async () => {
		for (let i = 0; i < 240; i++) {
			const ok = await fetch(`${base}/health`, {
				signal: AbortSignal.timeout(2000),
			}).then(
				(r) => r.ok,
				() => false,
			);
			if (ok) return;
			await sleep(500);
		}
		throw new Error(`the service never answered ${base}/health`);
	};
	const install = async (extra) => {
		const r = await pl(
			["service", "install", "--home", sb.workspace, "--port", String(sb.port)],
			extra,
		);
		assert(r.code === 0, `pl service install: ${r.out.slice(-400)}`);
		await healthy();
	};
	const sent = async (event, from) => {
		for (let i = 0; i < 80 && !since(from).includes(event); i++)
			await sleep(250);
		assert(
			since(from).includes(event),
			`the service sent no ${event}: ${JSON.stringify(since(from))}`,
		);
	};
	// Saving a git host token is a person's own action that sends integration_configured when on.
	let integrationId = null;
	const addToken = async (call, label) => {
		if (!integrationId) {
			const i = await call("/api/integrations", {
				method: "POST",
				body: JSON.stringify({
					templateId: "git-host-token",
					label: "Git host",
				}),
			});
			assert(i.status < 300, `POST /api/integrations ${i.status}`);
			integrationId = i.body.id;
		}
		const r = await call("/api/integrations/connections", {
			method: "POST",
			body: JSON.stringify({
				integrationId,
				label,
				credentials: { token: "gate-token" },
				connectionConfig: { host: "github.com" },
			}),
		});
		assert(r.status < 300, `POST /api/integrations/connections ${r.status}`);
	};

	// Choose on first, so the service's own boots may send. Under DO_NOT_TRACK this app can't send, so
	// it never uses up the day's one install_active that the service must send below.
	const first = up(sb, { tty: true, env: { ...env, DO_NOT_TRACK: "1" } });
	await first.ready();
	await chooseOn(first.base, sb, { enabled: false });
	await first.stop();

	const service = isolateService({
		configHome: sb.env.XDG_CONFIG_HOME,
		runtimeDir,
		tools: join(sb.dir, "tools"),
		systemctl,
	});
	try {
		writeFileSync(
			join(
				runtimeDir,
				"systemd",
				"user",
				`${UNIT}.d`,
				"60-gate-collector.conf",
			),
			`[Service]\nEnvironment="NODE_OPTIONS=--import=${ctx.preload}" "GATE_STUB_URL=${ctx.stub.url}"\n`,
		);
		const atDnt = mark();
		await install({ DO_NOT_TRACK: "1" });
		await sleep(5000);
		assert(
			readFileSync(service.unitPath, "utf8").includes("DO_NOT_TRACK=1"),
			"the unit lacks DO_NOT_TRACK=1",
		);
		assert(
			since(atDnt).length === 0,
			`installed under DO_NOT_TRACK=1, the service sent ${JSON.stringify(since(atDnt))}`,
		);

		// Control: the same unit without it sends, so the silence above is the switch, not the stub.
		const atOn = mark();
		await install({});
		await sent("install_active", atOn);
		const call = api(base, await pairOperator(sb, base));
		const atToken = mark();
		await addToken(call, "on");
		await sent("integration_configured", atToken);

		const off = await call("/api/settings/telemetry", {
			method: "PUT",
			body: JSON.stringify({ choice: "off" }),
		});
		assert(
			off.status === 200 && off.body?.enabled === false,
			`PUT telemetry off: ${off.status} ${JSON.stringify(off.body).slice(0, 200)}`,
		);
		const atOff = mark();
		const restart = await pl(["service", "restart"]);
		assert(
			restart.code === 0,
			`pl service restart: ${restart.out.slice(-400)}`,
		);
		await healthy();
		const after = api(base, await pairOperator(sb, base));
		await addToken(after, "off");
		await sleep(5000);
		assert(
			since(atOff).length === 0,
			`opted out and restarted, the service sent ${JSON.stringify(since(atOff))}`,
		);
		const settings = await after("/api/settings/telemetry");
		assert(
			settings.body?.enabled === false &&
				settings.body?.recentlySent?.length === 0,
			`Settings after the restart: ${JSON.stringify(settings.body).slice(0, 300)}`,
		);
		return "unit installed under DO_NOT_TRACK=1 keeps it and sent 0; without it install_active and integration_configured arrive; opted out in Settings, restarted, saved a token: 0 sent, Recently sent empty";
	} finally {
		await pl(["service", "uninstall"]);
		await run(systemctl, ["--user", "stop", UNIT], env);
		service.remove();
		await run(systemctl, ["--user", "daemon-reload"], env);
	}
}

const CHECKS = [
	["telemetry", checkTelemetry],
	["update", checkUpdate],
	["lock", checkLock],
	["reset", checkReset],
	["hosts", checkHosts],
	["upgrade", checkUpgrade],
	["rollback", checkRollback],
	["optout", checkOptOut],
];

function cleanup() {
	for (const handle of procs) killTree(handle.pid, "SIGKILL");
	ctx?.stub?.server.close();
	if (root) {
		try {
			rmSync(root, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 300,
			});
		} catch {
			// Windows may still hold a killed process's files; the runner's temp dir goes with it.
		}
	}
}
process.on("SIGINT", () => {
	cleanup();
	process.exit(130);
});
process.on("SIGTERM", () => {
	cleanup();
	process.exit(143);
});

async function main() {
	const names = CHECKS.map(([name]) => name);
	const only = opts.only
		?.split(",")
		.map((n) => n.trim())
		.filter(Boolean);
	if (only) {
		const unknown = only.filter((n) => !names.includes(n));
		// A typo would otherwise skip every check and exit 0.
		if (!only.length || unknown.length)
			throw new Error(
				`--only takes ${names.join(", ")}; got ${unknown.join(", ") || "nothing"}`,
			);
	}
	const wanted = only ?? names;
	for (const name of notApplicable(wanted))
		results.push(["N/A", name, NOT_APPLICABLE[name]]);
	const runnable = checksFor(wanted);
	if (runnable.length === 0) return printResults();
	// cross-spawn 8 refuses to run the npm.cmd shim written under TEMP when its path has ^ or %.
	if (WIN && /[\^%]/.test(tmpdir()))
		throw new Error(
			`TEMP (${tmpdir()}) has ^ or % in it; set TEMP to a path without them.`,
		);
	root = mkdtempSync(join(tmpdir(), "pl-gate-side-"));
	const { source, version } = appSource();
	const launcher = opts.launcher && resolve(opts.launcher);
	const release = prepareLauncher({
		...source,
		work: join(root, "release"),
		releases: [{ version, launcher: launcher ?? true }],
	});
	const prefix = join(root, "prefix");
	log(
		`installing the launcher ${version}, its archive from ${release.baseUrl}`,
	);
	npmInstall(prefix, release.launchers[version]);
	const pty = await import("@lydell/node-pty");
	ctx = {
		source,
		version,
		launcher,
		cli: cliOf(join(prefix, "node_modules", "prismalens")),
		launcherEnv: {
			PRISMALENS_RELEASE_BASE_URL: release.baseUrl,
			PRISMALENS_INSTALL_DIR: join(root, "launcher-cache"),
		},
		ptySpawn: (pty.default ?? pty).spawn,
		stub: await startStub(),
		preload: writePreload(),
	};
	// The first run unpacks the runtime; no check's readiness clock should pay for it.
	await warmLauncher(
		(args) =>
			runPl(args, { ...CLEAN_ENV, ...ctx.launcherEnv }, ctx.cli, 600_000),
		ctx.launcherEnv.PRISMALENS_INSTALL_DIR,
		version,
	);
	const printed = await runPl(
		["--version"],
		{ ...CLEAN_ENV, ...ctx.launcherEnv },
		ctx.cli,
	);
	assert(
		printed.code === 0 && printed.out.trim() === version,
		`--version after the launcher's first run: ${printed.code} ${printed.out}`,
	);
	for (const [name, fn] of CHECKS) {
		if (!runnable.includes(name)) continue;
		const t0 = Date.now();
		log(`${name}: running`);
		try {
			const detail = await fn();
			results.push(["PASS", name, detail, t0]);
		} catch (e) {
			results.push([e instanceof Skip ? "SKIP" : "FAIL", name, e.message, t0]);
		} finally {
			for (const handle of procs) killTree(handle.pid, "SIGKILL");
		}
		const [status, , detail] = results.at(-1);
		log(
			`${name}: ${status} (${Math.round((Date.now() - t0) / 1000)}s)${status === "FAIL" ? ` ${detail}` : ""}`,
		);
	}
	return printResults();
}

function printResults() {
	console.log("");
	for (const [status, name, detail] of results)
		console.log(`${status.padEnd(4)} ${name.padEnd(9)} ${detail}`);
	const skipped = results.filter(([s]) => s === "SKIP").length;
	if (opts["no-skip"] && skipped)
		console.log(`FAIL ${skipped} check(s) skipped and --no-skip is set`);
	return results.some(([s]) => s === "FAIL") || (opts["no-skip"] && skipped)
		? 1
		: 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	main()
		.then((code) => {
			cleanup();
			process.exit(code);
		})
		.catch((e) => {
			console.error(`gate-side-checks: ${e?.stack ?? e}`);
			cleanup();
			process.exit(1);
		});
