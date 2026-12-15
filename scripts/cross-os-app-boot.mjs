#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Cross-OS APP-BOOT smoke (issue #330): boot the packed `pl up` artifact from a
 * GLOBAL npm install and assert the application BEHAVES — on Linux, macOS and
 * Windows.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS — a booting process is not a working app
 * ---------------------------------------------------------------------------
 * `scripts/cross-os-smoke.sh` drives the CLI on all three OSes (`--version`,
 * `status`, a `serve` round-trip) and never boots the application, so nothing
 * in the 3-OS matrix asserted R1's actual claim: a stranger runs
 * `npm i -g prismalens && pl up` and gets a working app.
 *
 * `scripts/packed-smoke.sh` does boot it and does assert behaviour — but only
 * on ubuntu, inside a node:24-slim container, from a LOCAL `file:` install.
 * The two things most likely to break first on an unfamiliar platform are
 * exactly the two it cannot speak to:
 *
 *   1. `better-sqlite3` is a native addon. Whether its prebuilt binding
 *      resolves from a GLOBAL install on macOS-arm64 and windows-x64 is a
 *      per-platform question that a Linux container cannot answer.
 *   2. Nest's static SPA fallback (`ServeStaticModule` + the `exclude` list in
 *      `packages/api/src/app.module.ts`) is single-origin serving with no
 *      proxy. If that path-exclusion contract regresses, either the page 404s
 *      or the catch-all shadows `/api` — and a shadowed API looks like a
 *      working app right up until someone clicks something.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS ASSERTED, AND HOW EACH ONE CAN FAIL
 * ---------------------------------------------------------------------------
 * Every check below is written so that a plausible regression turns it red.
 * An assertion that cannot fail is worse than no assertion.
 *
 *   native binding   `better-sqlite3` is required and opened from the INSTALLED
 *                    package's own resolution root, before boot, so a missing
 *                    or ABI-mismatched `.node` reports itself instead of
 *                    surfacing as an unexplained boot failure 90s later.
 *   /health          200. Fails if the process never listens.
 *   route table      one route per major module answers its guard (401) rather than
 *                    the unregistered-path JSON 404. A module dropped from
 *                    `AppModule` boots and serves /health perfectly well; only its
 *                    routes go missing, which is what this catches.
 *   static asset     `/` must be the SPA shell, and the first same-origin JS/CSS
 *                    it references must come back 200 with a NON-HTML
 *                    content-type. The content-type half is the load-bearing
 *                    half: when an asset goes missing, the SPA fallback answers
 *                    `200 text/html` with index.html, so status alone is not
 *                    evidence that anything was served.
 *   /api not shadowed  `/api` is JSON service info, `/api/nonexistent` is a
 *                    JSON 404 (not the SPA shell), and an AUTHENTICATED
 *                    `GET /api/incidents` returns 200 after a real first-run
 *                    setup + sign-in. A catch-all that swallowed `/api` turns
 *                    all three into `200 text/html`.
 *   SPA deep route   a client-side path with no controller returns the shell,
 *                    i.e. the fallback is still doing its job.
 *   investigation    `pl up` refuses an investigation server-side on a machine
 *                    with no harness on PATH (#520), and forks nothing when it
 *                    does. Completing a run needs a real harness binary, which
 *                    the `harness-admission` CI job covers against OpenCode.
 *   clean shutdown   after terminating the process group / tree, no process
 *                    observed under it survives, and the port is released.
 *
 * ---------------------------------------------------------------------------
 * NOTES ON PORTABILITY
 * ---------------------------------------------------------------------------
 * Node, not bash. Windows has no `setsid`, no process groups worth the name,
 * and git-bash's `ps` sees only MSYS processes — `packed-smoke.sh`'s
 * `kill -TERM -$pid` has no portable translation. Process control, tree
 * walking and HTTP all live here instead, where each platform gets the one
 * mechanism that actually works on it.
 *
 * `pl up` is booted as `node <installed-bin>.js up` rather than through the
 * `pl` shim. The shim IS asserted (`pl --version` through the global bin dir,
 * below) but it is a wrapper: on Windows it is a `.cmd` that spawns a second
 * process under cmd.exe, which buys nothing here and makes the shutdown
 * assertion measure cmd.exe's teardown instead of the app's.
 *
 * Usage: node scripts/cross-os-app-boot.mjs
 *   Expects `prismalens` to be installed globally already (`npm i -g <tgz>` or
 *   `npm i -g prismalens@<version>`) — the workflow does that step so the
 *   install itself is a distinct, attributable failure.
 *
 * Env:
 *   PL_APP_BOOT_PORT           port to bind (default: a free ephemeral port)
 *   PL_APP_BOOT_TIMEOUT        seconds to wait for /health (default 180)
 *   PL_APP_BOOT_GLOBAL_ROOT    override for `npm root -g`
 *   PL_APP_BOOT_GLOBAL_PREFIX  override for `npm prefix -g`
 */

import { execFile, execFileSync, spawn } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { resolveWindowsPowerShell } from "../packages/@prismalens/config/src/utils/windows-powershell.ts";
// The Part A assertion sequence, shared with scripts/packed-smoke.sh (#551).
// Relative to this module's own URL, so it resolves whatever the cwd is — and
// it is why this job's sparse-checkout list carries a second entry.
import { assertRefusalGate } from "../packages/@prismalens/engine/scripts/refusal-gate-check.mjs";
import { retryableFetchError } from "./lib/app-boot-retry.mjs";

const WIN = process.platform === "win32";
const BOOT_TIMEOUT_S = Number(process.env.PL_APP_BOOT_TIMEOUT ?? 180);

let failures = 0;
const ok = (name, detail = "") =>
	console.log(`    OK   ${name}${detail ? ` — ${detail}` : ""}`);
const bad = (name, detail) => {
	failures++;
	console.error(`    FAIL ${name} — ${detail}`);
};
const die = (message) => {
	console.error(`APP-BOOT FAIL: ${message}`);
	process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Locate the global install
// ---------------------------------------------------------------------------

/**
 * Run a `.cmd`/`.bat` shim (npm, pl) portably.
 *
 * Since Node 18.20, execFile refuses to launch a `.cmd` without a shell
 * (CVE-2024-27980). `shell: true` would fix that but concatenates argv into one
 * unquoted string, so it breaks the moment a path contains a space — and the
 * global npm prefix is exactly the kind of path that can. Going through
 * `cmd.exe /c` with the shim as a normal argument keeps Node's own quoting.
 */
function runShim(file, args) {
	return execFileSync(
		WIN ? "cmd.exe" : file,
		WIN ? ["/d", "/s", "/c", file, ...args] : args,
		{ encoding: "utf8", windowsHide: true },
	).trim();
}

/** runShim without blocking the loop, for calls between HTTP requests (see processTable). */
async function runShimAsync(file, args) {
	const { stdout } = await execFileAsync(
		WIN ? "cmd.exe" : file,
		WIN ? ["/d", "/s", "/c", file, ...args] : args,
		{ encoding: "utf8", windowsHide: true },
	);
	return stdout.trim();
}

const npmOut = (args) => runShim(WIN ? "npm.cmd" : "npm", args);

// `npm root -g` is the answer in CI. The overrides exist because npm masks
// anything in its own output that looks like a credential — a scratch prefix
// under a path containing a UUID comes back as `.../***/...`, i.e. a path that
// does not exist — which makes local reproduction impossible without them.
const globalRoot =
	process.env.PL_APP_BOOT_GLOBAL_ROOT || npmOut(["root", "-g"]);
const globalPrefix =
	process.env.PL_APP_BOOT_GLOBAL_PREFIX || npmOut(["prefix", "-g"]);
const pkgDir = join(globalRoot, "prismalens");
const pkgManifest = join(pkgDir, "package.json");

console.log("==> the global install is present");
if (!existsSync(pkgManifest)) {
	die(
		`prismalens is not installed globally: ${pkgManifest} does not exist ` +
			`(global root = ${globalRoot}). Override with PL_APP_BOOT_GLOBAL_ROOT ` +
			"/ PL_APP_BOOT_GLOBAL_PREFIX if npm reported a masked path.",
	);
}
const version = JSON.parse(readFileSync(pkgManifest, "utf8")).version;
console.log(`    ${pkgDir} (v${version})`);

// The bin shim npm wrote for a global install. This is what a user actually
// types; assert it exists and runs before bypassing it for boot.
const shim = WIN
	? join(globalPrefix, "pl.cmd")
	: join(globalPrefix, "bin", "pl");
if (!existsSync(shim)) die(`the global \`pl\` shim is missing at ${shim}`);
const shimVersion = runShim(shim, ["--version"]);
if (shimVersion !== version) {
	die(
		`\`pl --version\` printed '${shimVersion}', package.json says '${version}'`,
	);
}
ok("global `pl` shim", `${shim} -> ${shimVersion}`);

// ---------------------------------------------------------------------------
// Native binding — asserted explicitly, before boot
// ---------------------------------------------------------------------------
// This is the whole reason the app-boot job runs on three OSes. Doing it as its
// own step means a platform without a usable prebuild says so in one line,
// rather than as a migration failure buried in a boot log.

console.log(
	"==> better-sqlite3's native binding loads from the global install",
);
try {
	const probe = execFileSync(
		process.execPath,
		[
			"-e",
			[
				"const { createRequire } = require('node:module');",
				"const r = createRequire(process.argv[1]);",
				"const Database = r('better-sqlite3');",
				"const db = new Database(':memory:');",
				"db.exec('create table t (a integer)');",
				"db.prepare('insert into t values (?)').run(1);",
				"const n = db.prepare('select count(*) as n from t').get().n;",
				"db.close();",
				"if (n !== 1) throw new Error('sqlite returned ' + n);",
				"console.log(r('better-sqlite3/package.json').version);",
			].join(""),
			pkgManifest,
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
	).trim();
	ok("better-sqlite3 opens an in-memory database", `v${probe}`);
} catch (error) {
	const detail = `${error.stderr ?? ""}${error.message ?? ""}`.trim();
	die(
		"better-sqlite3's native binding does not load from the global install " +
			`on ${process.platform}-${process.arch}. Every assertion below would ` +
			`fail for this one reason.\n${detail}`,
	);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function freePort() {
	return await new Promise((resolve, reject) => {
		const server = createServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

/** Resolves true when nothing is listening on `port`, false when the bind fails. */
async function portIsFree(port) {
	return await new Promise((resolve) => {
		const server = createServer();
		server.on("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});
}

const port = Number(process.env.PL_APP_BOOT_PORT ?? (await freePort()));
const scratch = mkdtempSync(join(tmpdir(), "pl-app-boot-"));
const workspace = join(scratch, "workspace");
mkdirSync(workspace, { recursive: true });
const logPath = join(scratch, "up.log");
const base = `http://127.0.0.1:${port}`;

// One retry on a fresh connection for a transient socket error (#742, #902).
const rawFetch = fetch;
globalThis.fetch = async (url, init) => {
	try {
		return await rawFetch(url, init);
	} catch (error) {
		const reason = retryableFetchError(error, url);
		if (!reason) throw error;
		console.log(`    RETRY ${init?.method ?? "GET"} ${url} after ${reason}`);
		return rawFetch(url, init);
	}
};

// Strip every inherited PRISMALENS_* key before setting our own. The workspace
// dir is the ONLY thing that keeps this run away from a developer's real
// ~/.prismalens database, so an inherited PRISMALENS_DB_URL or a stray
// PRISMALENS_HOME must not survive into the child.
const env = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !k.startsWith("PRISMALENS_")),
);
Object.assign(env, {
	CI: process.env.CI ?? "true",
	// Keeps an exported `off`; otherwise a local run counts as internal (#1021).
	PRISMALENS_TELEMETRY: process.env.PRISMALENS_TELEMETRY || "internal",
	PRISMALENS_HOME: workspace,
	PRISMALENS_HOST: "127.0.0.1",
	PRISMALENS_PORT: String(port),
});

const binJs = join(pkgDir, "dist", "bin", "prismalens.js");
if (!existsSync(binJs))
	die(`the installed bin entrypoint is missing: ${binJs}`);

console.log(`==> pl up on ${base} (workspace ${workspace})`);
const logStream = createWriteStream(logPath);
const child = spawn(process.execPath, [binJs, "up"], {
	env,
	stdio: ["ignore", "pipe", "pipe"],
	// A new process group on POSIX so the forked investigation child can be
	// reached by one signal. Windows has no equivalent; `taskkill /T` walks the
	// parent/child table instead (see stopApp).
	detached: !WIN,
	windowsHide: true,
});
child.stdout.pipe(logStream);
child.stderr.pipe(logStream);

let childExit = null;
child.on("exit", (code, signal) => {
	childExit = { code, signal };
});
child.on("error", (error) => die(`failed to start ${binJs}: ${error.message}`));

const readLog = (offset = 0) => {
	try {
		const buf = readFileSync(logPath);
		return offset > 0
			? buf.subarray(offset).toString("utf8")
			: buf.toString("utf8");
	} catch {
		return "";
	}
};
const getLogOffset = () => {
	try {
		return readFileSync(logPath).length;
	} catch {
		return 0;
	}
};
const dumpLog = (lines = 60) => {
	console.error("----- pl up log (tail) -----");
	console.error(readLog().split("\n").slice(-lines).join("\n"));
	console.error("----------------------------");
};

// ---------------------------------------------------------------------------
// Process-tree bookkeeping (for the orphan assertion)
// ---------------------------------------------------------------------------

/**
 * [pid, ppid] for every process on the machine. Async on purpose: a cold
 * PowerShell CIM query takes 3-6s on windows-latest, and blocking the loop that
 * long keeps undici from retiring a keep-alive socket the server already closed
 * at its 5s keepAliveTimeout, so the next request reads ECONNRESET.
 */
async function processTable() {
	const pairs = [];
	let out;
	try {
		if (WIN) {
			// `wmic` is gone from current Windows images; CIM is the supported path.
			// The script deliberately contains NO double quotes: Node escapes them
			// as \" on the command line, and powershell.exe's handling of that is
			// famously unreliable. `-join ' '` needs only single quotes, which pass
			// through untouched.
			({ stdout: out } = await execFileAsync(
				resolveWindowsPowerShell(),
				[
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					"Get-CimInstance Win32_Process | ForEach-Object { ($_.ProcessId, $_.ParentProcessId) -join ' ' }",
				],
				{ encoding: "utf8", windowsHide: true },
			));
		} else {
			({ stdout: out } = await execFileAsync("ps", ["-A", "-o", "pid=,ppid="], {
				encoding: "utf8",
			}));
		}
	} catch {
		return pairs;
	}
	for (const line of out.split("\n")) {
		const m = line.trim().match(/^(\d+)\s+(\d+)$/);
		if (m) pairs.push([Number(m[1]), Number(m[2])]);
	}
	return pairs;
}

/** Every transitive child of `root`, per one snapshot of the process table. */
async function descendantsOf(root) {
	const byParent = new Map();
	for (const [pid, ppid] of await processTable()) {
		if (!byParent.has(ppid)) byParent.set(ppid, []);
		byParent.get(ppid).push(pid);
	}
	const found = new Set();
	const queue = [root];
	while (queue.length) {
		for (const pid of byParent.get(queue.pop()) ?? []) {
			if (found.has(pid)) continue;
			found.add(pid);
			queue.push(pid);
		}
	}
	return found;
}

const isAlive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// EPERM means it exists and is not ours to signal — still alive.
		return error.code === "EPERM";
	}
};

/**
 * Every pid ever seen under `pl up`. POLLED rather than read once at teardown:
 * the investigation child reaches its terminal verdict in a couple of seconds,
 * so a single snapshot taken afterwards would find an empty set and leave the
 * orphan check unable to fail.
 *
 * Polling is confined to the fork phase, and starts only once the investigation
 * has been requested. On Windows each PowerShell CIM query costs seconds, and a
 * sampler running through the HTTP section would be measuring the assertions'
 * own latency. Nothing forks before the fork phase, so sampling earlier would
 * only cost time to observe nothing.
 */
const seenDescendants = new Set();
const sample = async () => {
	for (const pid of await descendantsOf(child.pid)) seenDescendants.add(pid);
};
let sampler = null;
const stopSampling = () => {
	if (sampler) clearInterval(sampler);
	sampler = null;
};

// ---------------------------------------------------------------------------
// Teardown
// ---------------------------------------------------------------------------

let stopped = false;
async function stopApp() {
	if (stopped) return { graceful: null };
	stopped = true;
	// Stop sampling BEFORE the kill: a snapshot that races the teardown would
	// record pids that were already exiting and report them as leaks.
	stopSampling();
	let graceful = null;

	if (WIN) {
		try {
			execFileSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		} catch {
			// already gone
		}
	} else {
		try {
			process.kill(-child.pid, "SIGTERM");
		} catch {
			// already gone
		}
		// A clean SIGTERM exit is part of the contract on POSIX: an app that has
		// to be SIGKILLed is an app that leaks whatever it was holding.
		for (let i = 0; i < 60 && childExit === null; i++) await sleep(250);
		graceful = childExit !== null;
		if (!graceful) {
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// already gone
			}
		}
	}
	for (let i = 0; i < 40 && childExit === null; i++) await sleep(250);
	return { graceful };
}

let cleanedUp = false;
const cleanup = () => {
	if (cleanedUp) return;
	cleanedUp = true;
	stopSampling();
	// Best-effort, synchronous: this runs on the abnormal paths too.
	if (WIN) {
		try {
			execFileSync("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		} catch {
			/* already gone */
		}
	} else {
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	}
	for (const pid of seenDescendants) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	}
	// Never let housekeeping decide the exit code. This runs inside the `exit`
	// handler, and on Windows an open SQLite/log handle makes rmSync throw
	// EBUSY — which would turn an all-green run red for no reason at all. The
	// runner discards its temp dir anyway.
	try {
		rmSync(scratch, { recursive: true, force: true });
	} catch (error) {
		console.warn(`    (could not remove ${scratch}: ${error.message})`);
	}
};
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, () => {
		cleanup();
		process.exit(130);
	});
}

// ---------------------------------------------------------------------------
// Wait for health
// ---------------------------------------------------------------------------

console.log(`==> waiting up to ${BOOT_TIMEOUT_S}s for ${base}/health`);
let healthy = false;
for (let i = 0; i < BOOT_TIMEOUT_S * 4 && !healthy; i++) {
	if (childExit !== null) {
		dumpLog();
		die(
			`pl up exited before it served /health (code ${childExit.code}, signal ${childExit.signal})`,
		);
	}
	try {
		const response = await fetch(`${base}/health`, {
			signal: AbortSignal.timeout(4000),
		});
		if (response.status === 200) healthy = true;
	} catch {
		// not listening yet
	}
	if (!healthy) await sleep(250);
}
if (!healthy) {
	dumpLog();
	die(`pl up did not serve /health within ${BOOT_TIMEOUT_S}s`);
}
ok("/health 200");

// Route paths are the product's published HTTP contract; the Nest log text this
// used to count is not (PR #394). An unregistered path answers the JSON 404
// asserted below, so a module missing from `AppModule` reports itself by name.
const BOOT_ROUTES = [
	"/api/incidents",
	"/api/thread-records",
	"/api/alerts",
	"/api/services",
	"/api/events",
	"/api/integrations",
];
const unregistered = [];
for (const route of BOOT_ROUTES) {
	let observed;
	try {
		const response = await fetch(base + route, {
			signal: AbortSignal.timeout(10_000),
		});
		observed = response.status === 404 ? "404 (not registered)" : null;
	} catch (error) {
		observed = `unreachable: ${error.message}`;
	}
	if (observed) unregistered.push(`${route} → ${observed}`);
}
if (unregistered.length > 0) {
	dumpLog();
	die(
		`pl up did not finish booting — ${unregistered.join(", ")}; the route table is incomplete`,
	);
}
ok("route table registered", `${BOOT_ROUTES.length} module routes answer`);

if (readLog().includes("CORS enabled for origins")) {
	bad("single-origin serving", "the vestigial CORS allowlist is back");
}

// ---------------------------------------------------------------------------
// The HTTP contract
// ---------------------------------------------------------------------------

/**
 * Better Auth rejects a state-changing request that carries no Origin
 * (MISSING_OR_NULL_ORIGIN) — its CSRF floor. A browser always sends one; a bare
 * fetch does not. Same-origin, because under `pl up` that is the only origin
 * there is: `trustedOrigins` is built from the resolved loopback bind in
 * `auth.service.ts`, so no PRISMALENS_FRONTEND_URL is needed here.
 */
const json = (path, init) =>
	fetch(base + path, {
		...init,
		headers: {
			"content-type": "application/json",
			origin: base,
			...(init?.headers ?? {}),
		},
	});

const isHtml = (body) => /^\s*<(?:!doctype html|html)/i.test(body);

console.log("==> the site root is the dashboard, and its assets are served");
const root = await fetch(`${base}/`);
const rootBody = await root.text();
let assetPath = null;
if (root.status === 200 && isHtml(rootBody)) {
	ok("/ serves the SPA shell", `${rootBody.length} bytes`);
	// Take the asset reference from the shipped index.html rather than guessing
	// a build-tool-specific path: a Vite/Rolldown output rename must not quietly
	// turn this check into a no-op against a URL nothing ever requested.
	assetPath =
		[...rootBody.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/gi)]
			.map((m) => m[1])
			.find(
				(url) =>
					url.startsWith("/") &&
					!url.startsWith("//") &&
					/\.(?:js|mjs|css)(?:\?|$)/i.test(url),
			) ?? null;
} else {
	bad("/", `status ${root.status}, body starts "${rootBody.slice(0, 80)}"`);
}

if (!assetPath) {
	bad(
		"static asset",
		"index.html references no same-origin .js/.css — nothing to prove the SPA build shipped",
	);
} else {
	const asset = await fetch(base + assetPath);
	const assetType = asset.headers.get("content-type") ?? "";
	const assetBody = await asset.text();
	// Status 200 is NOT sufficient. A missing asset falls through to the SPA
	// catch-all, which answers 200 text/html with index.html — so the
	// content-type and the body shape are what actually detect a missing file.
	if (asset.status !== 200) {
		bad(`static asset ${assetPath}`, `status ${asset.status}`);
	} else if (/text\/html/i.test(assetType) || isHtml(assetBody)) {
		bad(
			`static asset ${assetPath}`,
			`served the SPA fallback instead of the file (content-type ${assetType}) — the asset is missing from the package`,
		);
	} else if (assetBody.length === 0) {
		bad(`static asset ${assetPath}`, "served an empty body");
	} else {
		ok(
			`static asset ${assetPath}`,
			`${assetBody.length} bytes, content-type ${assetType}`,
		);
	}
}

console.log("==> the SPA catch-all did not shadow the API");
const info = await fetch(`${base}/api`);
const infoType = info.headers.get("content-type") ?? "";
info.status === 200 && infoType.includes("json")
	? ok("/api serves JSON service info")
	: bad("/api", `status ${info.status}, content-type ${infoType}`);

const missing = await fetch(`${base}/api/nonexistent`);
const missingType = missing.headers.get("content-type") ?? "";
missing.status === 404 && missingType.includes("application/json")
	? ok("/api/nonexistent 404 JSON")
	: bad(
			"/api/nonexistent",
			`status ${missing.status}, content-type ${missingType} — the catch-all is answering under /api`,
		);

const deep = await fetch(`${base}/incidents/no-such-client-route`);
const deepBody = await deep.text();
deep.status === 200 && isHtml(deepBody)
	? ok("SPA deep route falls back to the shell")
	: bad(
			"SPA deep route",
			`status ${deep.status}, body starts "${deepBody.slice(0, 60)}"`,
		);

console.log("==> an authenticated /api call succeeds after pairing");
const pairOut = await runShimAsync(shim, [
	"pair",
	"--start-runs",
	"--home",
	workspace,
]);
const pairToken = pairOut.match(/\/pair#([^\s#]+)/)?.[1] ?? "";

const redeem = await json("/api/pairing/redeem", {
	method: "POST",
	body: JSON.stringify({ token: pairToken, name: "Cross-OS App Boot" }),
});
const setCookie = redeem.headers.getSetCookie?.() ?? [];
const deviceCookie = setCookie.find((c) => c.startsWith("prismalens.device."));
const cookie = deviceCookie ? deviceCookie.split(";")[0] : "";
if (redeem.status === 200 && cookie) {
	ok("POST /api/pairing/redeem 200 with device cookie");
} else {
	bad(
		"POST /api/pairing/redeem",
		`status ${redeem.status}, cookies ${setCookie.length}, body ${(await redeem.text()).slice(0, 200)}`,
	);
}

const whoamiWith = await json("/api/operator/whoami", {
	headers: { cookie },
});
const whoamiWithBody = await whoamiWith.json().catch(() => ({}));
if (whoamiWith.status === 200 && whoamiWithBody.via === "device") {
	ok("GET /api/operator/whoami with cookie says device");
} else {
	bad(
		"GET /api/operator/whoami with cookie",
		`status ${whoamiWith.status}, via ${whoamiWithBody.via}`,
	);
}

const whoamiWithout = await json("/api/operator/whoami");
const whoamiWithoutBody = await whoamiWithout.json().catch(() => ({}));
if (whoamiWithout.status === 200 && whoamiWithoutBody.via === null) {
	ok("GET /api/operator/whoami without cookie says null");
} else {
	bad(
		"GET /api/operator/whoami without cookie",
		`status ${whoamiWithout.status}, via ${whoamiWithoutBody.via}`,
	);
}

const redeemAgain = await json("/api/pairing/redeem", {
	method: "POST",
	body: JSON.stringify({ token: pairToken, name: "Cross-OS App Boot" }),
});
if (redeemAgain.status === 400) {
	ok("POST /api/pairing/redeem again 400");
} else {
	bad(
		"POST /api/pairing/redeem again",
		`status ${redeemAgain.status}: ${(await redeemAgain.text()).slice(0, 200)}`,
	);
}

const devices = await fetch(`${base}/api/pairing/devices`, {
	headers: { cookie },
});
if (devices.status === 403) {
	ok("GET /api/pairing/devices with device cookie 403");
} else {
	bad("GET /api/pairing/devices", `status ${devices.status}`);
}

const threads = await json("/api/thread-records?limit=1", {
	headers: { cookie },
});
const page = await threads.json().catch(() => null);
if (
	threads.status === 200 &&
	threads.headers.get("content-type")?.includes("json") &&
	Array.isArray(page?.data) &&
	page.data.length <= 1 &&
	page.pagination?.limit === 1
) {
	ok("authenticated GET /api/thread-records 200 JSON with a thread page");
} else {
	bad(
		"authenticated GET /api/thread-records",
		`status ${threads.status}, expected a thread page with limit 1`,
	);
}

const incidents = await fetch(`${base}/api/incidents`, { headers: { cookie } });
const incidentsType = incidents.headers.get("content-type") ?? "";
const incidentsBody = await incidents.text();
if (
	incidents.status === 200 &&
	incidentsType.includes("json") &&
	!isHtml(incidentsBody)
) {
	ok("authenticated GET /api/incidents 200 JSON");
} else {
	bad(
		"authenticated GET /api/incidents",
		`status ${incidents.status}, content-type ${incidentsType}, body starts "${incidentsBody.slice(0, 80)}"`,
	);
}

// ---------------------------------------------------------------------------
// The refusal (Part A), the fork (Part B), and then a clean shutdown
// ---------------------------------------------------------------------------
// `pl up` refuses unrunnable investigations server-side (412, #520). Making a
// run actually START needs a harness binary on PATH, and the refusal gate above
// asserts the opposite (a runnable machine fails its clean-machine
// precondition), so the two cannot share one `pl up`. The run path is covered
// against real OpenCode by the `harness-admission` job instead.

console.log(
	"==> pl up refuses unrunnable investigation on a clean machine (#520)",
);
await assertRefusalGate({
	json,
	cookie,
	// The environment-specific half, which stays here: this job's checkout is
	// sparse, so the harness gate is imported straight from the INSTALLED
	// package's own node_modules rather than the repo's, which is not present
	// here at all. The assertion sequence over the verdict is shared (#551).
	resolveExpected: async () => {
		const { resolveHarnessSelection } = await import(
			pathToFileURL(
				join(
					pkgDir,
					"node_modules",
					"@prismalens",
					"config",
					"dist",
					"harness-selection.js",
				),
			)
		);
		return resolveHarnessSelection({
			envHarness: process.env.PRISMALENS_HARNESS,
		});
	},
	readLog: () => readLog(),
	getLogOffset,
	ok,
	bad,
	incidentTitle: "cross-os app boot refusal probe",
	sample,
});

console.log("==> shutdown leaves nothing behind");
await sample();
const observed = [...seenDescendants];
// One process, one database: nothing forks, so zero observed
// descendants here is the correct outcome, not a precondition failure. The
// orphan assertion below still runs unconditionally and still fails if any
// descendant pid (a harness process, the only kind `pl up` can spawn) is still
// alive after shutdown.
const { graceful } = await stopApp();

if (childExit === null) {
	bad("shutdown", "the pl up process was still alive after the kill");
} else if (!WIN && graceful === false) {
	bad("shutdown", "pl up ignored SIGTERM and had to be SIGKILLed");
} else {
	ok("pl up exited", WIN ? "taskkill /T" : `SIGTERM (graceful: ${graceful})`);
}

// Give the OS a moment to reap, then look for anything that outlived the tree.
let survivors = [];
for (let i = 0; i < 20; i++) {
	survivors = observed.filter(isAlive);
	if (survivors.length === 0) break;
	await sleep(500);
}
survivors.length === 0
	? ok(
			"no orphaned children",
			`${observed.length} descendant pid(s) observed, 0 alive`,
		)
	: bad(
			"orphaned children",
			`still alive after shutdown: ${survivors.join(", ")}`,
		);

// The port is the user-visible symptom of a leak: an orphan holding the
// listening socket makes the next `pl up` fail with EADDRINUSE.
(await portIsFree(port))
	? ok(`port ${port} released`)
	: bad(`port ${port}`, "still bound after shutdown");

if (failures > 0) {
	console.error(`\nAPP-BOOT FAIL: ${failures} assertion(s) failed`);
	process.exit(1);
}
console.log(
	`\nAPP-BOOT OK (prismalens ${version}, node ${process.version}, ${process.platform}-${process.arch})`,
);
