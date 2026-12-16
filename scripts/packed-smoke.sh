#!/usr/bin/env sh
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Sumit Patel
#
# Packed-artifact smoke (work-005 R0.d): prove the npm tarball installs and runs
# in a CLEAN environment — no pnpm, no monorepo, no devDependencies, no repo
# checkout. Catches what unit tests structurally cannot: missing `files`,
# undeclared dependencies, broken bin/shebang wiring, ESM resolution against
# the published layout, engines mismatches.
#
# Since #237 this is also the `pl up` gate: the tarball carries the NestJS API,
# the forked investigation child and the built SPA, so the smoke boots the whole
# application from the INSTALLED package and drives it over HTTP. A boot log
# without the `PrismaLens API running` ready record means it never listened, so
# that record is asserted FIRST and hard, before any HTTP assertion.
#
# Usage: packed-smoke.sh <dir-with-tarball>
#   The dir must hold the app tarball from `node scripts/pack-cli.mjs`:
#   prismalens-<version>.tgz. What npm serves is the launcher (#717): this builds
#   this machine's standalone archive of that tarball into a local release mirror,
#   installs the packed launcher, and the launcher runs the archive.
#
# Runs on POSIX sh + node + npm only (works inside node:24-slim). HTTP probes use
# node's built-in fetch — the slim images carry no curl.
set -eu

TARBALLS=$(cd "${1:?usage: packed-smoke.sh <dir-with-tarball>}" && pwd)
# Resolved BEFORE the cd below, and absolute: the HTTP probe is written into the
# installed package (see PROBE_MJS) and runs with cwd inside $SCRATCH, so it can
# only reach the shared Part A module (#551) by absolute path. This is the second
# entry in this job's sparse-checkout list in .github/workflows/ci.yml.
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REFUSAL_GATE_LIB="$SCRIPT_DIR/../packages/@prismalens/engine/scripts/refusal-gate-check.mjs"
[ -f "$REFUSAL_GATE_LIB" ] || {
	echo "SMOKE FAIL: $REFUSAL_GATE_LIB is missing — widen the job's sparse-checkout" >&2
	exit 1
}
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT
cd "$SCRATCH"

fail() {
	echo "SMOKE FAIL: $1" >&2
	exit 1
}

find_tarball() {
	# $1: filename prefix. The [0-9] in the glob anchors the version digit so
	# the prefix cannot accidentally match a differently-named tarball.
	for f in "$TARBALLS"/$1[0-9]*.tgz; do
		[ -e "$f" ] || fail "no tarball matching $1*.tgz in $TARBALLS"
		echo "$f"
		return
	done
}

APP_TGZ=$(find_tarball "prismalens-")

echo "==> app tarball:"
echo "    $APP_TGZ"

echo "==> this machine's archive in a local release mirror, and the launcher (#717)"
node "$SCRIPT_DIR/lib/launcher-mirror.mjs" --tarball "$APP_TGZ" --out "$SCRATCH/release" >/dev/null || fail "could not build the archive and launcher"
RELEASE_JSON="$SCRATCH/release/mirror.json"
CLI_TGZ=$(node -p "Object.values(require('$RELEASE_JSON').launchers)[0]")
PRISMALENS_RELEASE_BASE_URL=$(node -p "require('$RELEASE_JSON').baseUrl")
PRISMALENS_INSTALL_DIR="$SCRATCH/launcher-cache"
export PRISMALENS_RELEASE_BASE_URL PRISMALENS_INSTALL_DIR
echo "    launcher $CLI_TGZ"
echo "    mirror   $PRISMALENS_RELEASE_BASE_URL"

echo "==> the launcher names no dependency; the app tarball bundles every @prismalens/* (#717, #237)"
# A registry proxy that drops bundle metadata 404s on any first-party name (#717): the
# package npm serves must name none, while the archive's app keeps its bundled closure.
tar -xzOf "$CLI_TGZ" package/package.json | node -e "
	const pkg = JSON.parse(require('fs').readFileSync(0, 'utf8'));
	const fields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies'];
	const named = fields.filter((f) => pkg[f] !== undefined);
	if (named.length) { console.error('the launcher declares ' + named.join(', ')); process.exit(1); }
" || fail "the launcher's manifest declares dependencies"
tar -xzOf "$APP_TGZ" package/package.json | node -e "
	const pkg = JSON.parse(require('fs').readFileSync(0, 'utf8'));
	const bundled = new Set(pkg.bundleDependencies ?? []);
	const deps = Object.entries(pkg.dependencies ?? {});
	const first = deps.filter(([n]) => n.startsWith('@prismalens/'));
	if (first.length === 0) { console.error('no @prismalens/* dependencies at all'); process.exit(1); }
	for (const [n] of first) {
		if (!bundled.has(n)) { console.error(n + ' is not in bundleDependencies'); process.exit(1); }
	}
	for (const [n, spec] of deps) {
		if (String(spec).startsWith('workspace:') || String(spec).startsWith('catalog:')) {
			console.error(n + ' still carries an unresolved ' + spec); process.exit(1);
		}
	}
	console.log('    ' + first.length + ' bundled, ' + (deps.length - first.length) + ' installed from the registry');
" || fail "the app tarball's dependency/bundleDependencies contract is broken"

cat > package.json <<EOF
{
	"name": "packed-smoke-scratch",
	"private": true,
	"dependencies": { "prismalens": "file:$CLI_TGZ" }
}
EOF

echo "==> npm install (clean scratch dir, engines enforced)"
node "$SCRIPT_DIR/lib/npm-install-retry.mjs" npm install --engine-strict --no-audit --no-fund --loglevel=error || fail "npm install of the packed tarball failed"

BIN="$SCRATCH/node_modules/.bin"
[ -x "$BIN/prismalens" ] || fail "prismalens bin not linked"
[ -x "$BIN/pl" ] || fail "pl bin alias not linked"

echo "==> --version matches the packed package.json, through the archive the launcher unpacked"
EXPECTED=$(node -p "require('$SCRATCH/node_modules/prismalens/package.json').version")
PKG=$(node "$SCRIPT_DIR/lib/launcher-mirror.mjs" warm "$BIN/prismalens" "$PRISMALENS_INSTALL_DIR" "$EXPECTED") || fail "the launcher's first run unpacked no runtime of $EXPECTED"
GOT=$("$BIN/prismalens" --version) || fail "--version failed"
[ "$GOT" = "$EXPECTED" ] || fail "--version printed '$GOT', package.json says '$EXPECTED'"
echo "    $GOT"

echo "==> the copied first-party closure survived into the runtime"
# `pl up` resolves @prismalens/api from the archive's app; if it lost the closure,
# the launcher still runs and `pl up` fails at the first user's first command.
for p in api database engine config contracts logger auth integrations; do
	[ -d "$PKG/node_modules/@prismalens/$p" ] || fail "@prismalens/$p is missing from the installed package"
done
[ -f "$PKG/node_modules/@prismalens/api/public/index.html" ] || fail "the SPA is missing from the installed package"
# Installing must send nothing anywhere: @scarf/scarf reports installs from its postinstall (#637 O4).
[ -z "$(find "$SCRATCH/node_modules" "$PKG" -type d -path '*/@scarf/scarf' -print -quit)" ] || fail "@scarf/scarf is in the install tree; it phones home on npm install"

echo "==> doctor passes on a clean machine with no agent and points at Settings → Agent (#907)"
# Agents are the app's to check, never the doctor's: no agent is not a failure.
set +e
DOCTOR_OUT=$("$BIN/pl" doctor 2>&1)
DOCTOR_EXIT=$?
set -e
# node:24-slim may carry no git, which the doctor rightly fails on.
if command -v git >/dev/null 2>&1; then
	[ "$DOCTOR_EXIT" -eq 0 ] || fail "doctor exited $DOCTOR_EXIT in a clean env with no agent:
$DOCTOR_OUT"
else
	[ "$DOCTOR_EXIT" -ne 0 ] && echo "$DOCTOR_OUT" | grep -q "git missing" || fail "doctor did not fail on the missing git alone:
$DOCTOR_OUT"
	echo "$DOCTOR_OUT" | grep -q "1 required check(s) failed" || fail "doctor failed on more than git:
$DOCTOR_OUT"
fi
echo "$DOCTOR_OUT" | grep -q "Settings → Agent" || fail "doctor output does not point at Settings → Agent (#907):
$DOCTOR_OUT"

echo "==> a machine with no agent is told it is not installed, never to run 'claude /login' (#518)"
# The clean-machine falsifier a developer box cannot run: node:24-slim carries no
# agent binary, so this is the only place the not-installed verdict is real
# rather than injected. The advice must name the gap the machine actually has.
#
# Loaded as a real .mjs INSIDE the packed install, not via createRequire:
# @prismalens/config is "type": "module" and its ./harness-auth subpath declares
# only an "import" condition, so the CJS loader cannot reach it
# (ERR_PACKAGE_PATH_NOT_EXPORTED). Anchoring the file in $PKG keeps the bare
# specifier resolving through the package's own exports map — the same door
# the API process goes through — instead of deep-linking past it into dist/.
PROBE_MJS="$PKG/prismalens-smoke-verdicts.mjs"
cat > "$PROBE_MJS" <<'VERDICTS'
import { listHarnessStatus } from "@prismalens/config/harness-selection";

for (const h of listHarnessStatus()) {
	console.log(`${h.id}|${h.installed ? "installed" : "not-installed"}|${h.install}`);
}
VERDICTS
set +e
VERDICT_OUT=$(node "$PROBE_MJS" 2>&1)
VERDICT_EXIT=$?
set -e
rm -f "$PROBE_MJS"
[ "$VERDICT_EXIT" -eq 0 ] || fail "could not resolve harness verdicts from the packed install:
$VERDICT_OUT"

echo "$VERDICT_OUT" | grep -q "opencode|not-installed|" || fail "opencode status on a no-agent machine is not 'not-installed':
$VERDICT_OUT"
echo "$VERDICT_OUT" | grep -q "claude-code|not-installed|" || fail "claude-code status on a no-agent machine is not 'not-installed':
$VERDICT_OUT"
echo "$VERDICT_OUT" | grep -q "npm i -g opencode-ai" || fail "status does not carry the install hint:
$VERDICT_OUT"
echo "    $(echo "$VERDICT_OUT" | head -1)"

echo "==> pl up boots the whole application from the installed package"
# Everything below drives the artifact under test over HTTP. It exists because a
# packaging change can leave the CLI perfectly installable and the APPLICATION
# unbootable — which is exactly what happened in spike #327.
UP_DIR="$SCRATCH/up"
mkdir -p "$UP_DIR"
UP_LOG="$UP_DIR/up.log"
PORT=${PRISMALENS_SMOKE_PORT:-3931}

# `pl up` FORKS a child per investigation, and this smoke starts one. Killing
# only the parent orphans it, which then holds the port and the scratch dir. So
# run the whole thing in its own process group and kill the group.
if command -v setsid >/dev/null 2>&1; then
	SETSID=setsid
else
	SETSID=
fi
# The gates below read info-level records off the console; quiet (the default) sends
# those only to the log file, which is asserted separately (#610). CI keeps `pl up`
# from opening a browser on the startup link it prints.
CI="${CI:-true}" \
PRISMALENS_TELEMETRY="${PRISMALENS_TELEMETRY:-internal}" \
PRISMALENS_HOME="$UP_DIR/workspace" \
PRISMALENS_LOG_CONSOLE=verbose \
PRISMALENS_HOST=127.0.0.1 \
PRISMALENS_PORT="$PORT" \
NODE_ENV=development \
	$SETSID "$BIN/pl" up > "$UP_LOG" 2>&1 &
UP_PID=$!
stop_up() {
	if [ -n "$SETSID" ]; then
		kill -TERM "-$UP_PID" 2>/dev/null || true
		kill -9 "-$UP_PID" 2>/dev/null || true
	fi
	kill -9 "$UP_PID" 2>/dev/null || true
}
# shellcheck disable=SC2064
trap "stop_up; rm -rf '$SCRATCH'" EXIT

i=0
while [ "$i" -lt 120 ]; do
	grep -q "PrismaLens API running" "$UP_LOG" 2>/dev/null && break
	kill -0 "$UP_PID" 2>/dev/null || break
	i=$((i + 1))
	sleep 1
done

# THE gate (#327): the ready record is written only once the server listens, and
# Nest's route and start records are debug, absent at the default level.
if ! grep -q "PrismaLens API running" "$UP_LOG" 2>/dev/null; then
	echo "----- boot log -----" >&2
	tail -60 "$UP_LOG" >&2
	fail "pl up never logged 'PrismaLens API running' — it died or never listened, so no HTTP assertion below means anything"
fi
echo "    ready: $(grep -m1 "PrismaLens API running" "$UP_LOG")"

APP_LOG="$UP_DIR/workspace/logs/prismalens.1.log"
# The file transport writes from a worker thread, so it may trail the console.
i=0
until grep -q "PrismaLens API running" "$APP_LOG" 2>/dev/null || [ "$i" -ge 10 ]; do
	i=$((i + 1))
	sleep 1
done
grep -q "PrismaLens API running" "$APP_LOG" 2>/dev/null || fail "the API log file $APP_LOG is missing or has no ready record"
# Started under NODE_ENV=development above: pl up must run the packaged app as production anyway.
grep -q '"environment":"production"' "$APP_LOG" || fail "pl up did not run as production under an inherited NODE_ENV=development"
[ -L "$UP_DIR/workspace/logs/prismalens.log" ] && fail "a log symlink is back; it needs admin on Windows"
echo "    log file: $APP_LOG"

grep -q "CORS enabled for origins" "$UP_LOG" && fail "the vestigial CORS allowlist is back — pl up is single-origin"

HTTP_PROBE_MJS="$PKG/prismalens-smoke-http-probe.mjs"
cat > "$HTTP_PROBE_MJS" <<'PROBE'
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { resolveHarnessSelection } from "@prismalens/config/harness-selection";

const base = process.env.PRISMALENS_SMOKE_BASE;
const bootLog = process.argv[2];
// The Part A assertion sequence, shared with scripts/cross-os-app-boot.mjs
// (#551). This file lives inside the installed package so that the bare
// specifier above resolves, which puts the repo checkout out of relative reach —
// hence the absolute path handed in by the shell.
const { assertRefusalGate } = await import(
	pathToFileURL(process.argv[3]).href
);
const plBin = process.argv[4];
const workspaceDir = process.argv[5];
let failed = 0;

const ok = (name, detail = "") => console.log(`    OK   ${name}${detail ? " — " + detail : ""}`);
const bad = (name, detail) => { failed++; console.error(`    FAIL ${name} — ${detail}`); };

// Better Auth rejects a state-changing request with no Origin
// (MISSING_OR_NULL_ORIGIN), which is its CSRF floor. A browser always sends
// one; a bare fetch does not, so the probe supplies it — same-origin, because
// that is the only origin `pl up` has.
const json = (path, init) =>
	fetch(base + path, {
		...init,
		headers: {
			"content-type": "application/json",
			origin: base,
			...(init?.headers ?? {}),
		},
	});


(async () => {
	// --- health ---------------------------------------------------------------
	const health = await fetch(base + "/health");
	health.status === 200 ? ok("/health 200") : bad("/health", `status ${health.status}`);

	// --- the site root is the DASHBOARD, not the API's service-info JSON -------
	// A controller route registered before the static middleware wins, so `/`
	// silently returned `{"name":"PrismaLens API",...}` and `pl up` looked broken
	// on the very first page a user opens.
	const root = await fetch(base + "/");
	const rootBody = await root.text();
	if (root.status === 200 && /<!DOCTYPE html>/i.test(rootBody)) {
		ok("/ serves the dashboard");
	} else {
		bad("/", `status ${root.status}, body starts "${rootBody.slice(0, 80)}"`);
	}
	// ...and the service info moved to /api rather than disappearing.
	const info = await fetch(base + "/api");
	info.status === 200 && (info.headers.get("content-type") ?? "").includes("json")
		? ok("/api still serves the service info")
		: bad("/api", `status ${info.status}`);

	// --- SPA deep route: a client-side path the API has no controller for ------
	const deep = await fetch(base + "/threads/does-not-exist-in-any-router");
	const deepBody = await deep.text();
	if (deep.status === 200 && /<!DOCTYPE html>/i.test(deepBody)) {
		ok("SPA deep route 200 text/html", `${deepBody.length} bytes`);
	} else {
		bad("SPA deep route", `status ${deep.status}, body starts "${deepBody.slice(0, 60)}"`);
	}

	// --- the API's own 404 must NOT be swallowed by the SPA fallback -----------
	const missing = await fetch(base + "/api/nonexistent");
	const missingType = missing.headers.get("content-type") ?? "";
	if (missing.status === 404 && missingType.includes("application/json")) {
		ok("/api/nonexistent 404 JSON");
	} else {
		bad("/api/nonexistent", `status ${missing.status}, content-type ${missingType}`);
	}

	// Pair a device before testing the operator session.
	const pairOut = execFileSync(plBin, ["pair", "--start-runs", "--home", workspaceDir], {
		encoding: "utf8",
	});
	const token = pairOut.match(/\/pair#([^\s#]+)/)?.[1] ?? "";

	const redeem = await json("/api/pairing/redeem", {
		method: "POST",
		body: JSON.stringify({ token, name: "packed smoke" }),
	});
	const setCookie = redeem.headers.getSetCookie?.() ?? [];
	const deviceCookie = setCookie.find((c) =>
		c.startsWith("prismalens.device."),
	);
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
		body: JSON.stringify({ token, name: "packed smoke" }),
	});
	if (redeemAgain.status === 400) {
		ok("POST /api/pairing/redeem again 400");
	} else {
		bad(
			"POST /api/pairing/redeem again",
			`status ${redeemAgain.status}: ${(await redeemAgain.text()).slice(0, 200)}`,
		);
	}

	const devices = await fetch(base + "/api/pairing/devices", {
		headers: { cookie },
	});
	if (devices.status === 403) {
		ok("GET /api/pairing/devices with device cookie 403");
	} else {
		bad("GET /api/pairing/devices", `status ${devices.status}`);
	}

	// --- the startup link: the host's own session ---------------
	// `pl up` prints it after /health answers, so it can trail the boot line.
	let startupToken = "";
	for (let i = 0; i < 60 && !startupToken; i++) {
		startupToken =
			fs.readFileSync(bootLog, "utf8").match(/Open: \S+\/pair#([^\s#]+)/)?.[1] ?? "";
		if (!startupToken) await new Promise((r) => setTimeout(r, 500));
	}
	const hostRedeem = await json("/api/pairing/redeem", {
		method: "POST",
		body: JSON.stringify({ token: startupToken }),
	});
	const hostCookie =
		(hostRedeem.headers.getSetCookie?.() ?? [])
			.find((c) => c.startsWith("prismalens.device."))
			?.split(";")[0] ?? "";
	const hostDevices = hostCookie
		? await fetch(base + "/api/pairing/devices", { headers: { cookie: hostCookie } })
		: null;
	if (hostDevices?.status === 200) {
		ok("pl up's startup link pairs a session that manages devices");
	} else {
		bad(
			"pl up's startup link",
			`token ${startupToken ? "found" : "missing"}, redeem ${hostRedeem.status}, devices ${hostDevices?.status}`,
		);
	}

	// Use the operator session so a live handler cannot pass through an auth refusal.
	const retired = [
		["POST", "/api/webhooks/generic", { title: "Probe", severity: "high" }],
		["POST", "/api/webhooks/prometheus", { alerts: [] }],
		["POST", "/api/alerts/test", { serviceName: "probe" }],
		["POST", "/api/alerts", { title: "Probe", severity: "high" }],
		["POST", "/api/events", { source: "probe", eventType: "alert", payload: {} }],
		["GET", "/api/webhooks/token"],
		["GET", "/api/webhooks/last-delivery"],
		["GET", "/api/alerts/uncorrelated"],
		["GET", "/api/alerts/00000000-0000-0000-0000-000000000000"],
		["PATCH", "/api/alerts/00000000-0000-0000-0000-000000000000", {}],
		["DELETE", "/api/alerts/00000000-0000-0000-0000-000000000000"],
		["POST", "/api/alerts/00000000-0000-0000-0000-000000000000/acknowledge", {}],
		["POST", "/api/alerts/00000000-0000-0000-0000-000000000000/resolve", {}],
		["POST", "/api/alerts/00000000-0000-0000-0000-000000000000/correlate", {}],
	];
	for (const [method, path, body] of retired) {
		const res = await json(path, { method, headers: { cookie: hostCookie }, body: JSON.stringify(body) });
		const expected = { statusCode: 404, message: "Cannot " + method + " " + path, error: "Not Found" };
		if (res.status === 404 && res.headers.get("content-type")?.split(";")[0] === "application/json"
			&& isDeepStrictEqual(await res.json(), expected)) {
			ok(method + " " + path + " 404 JSON");
		} else {
			bad(method + " " + path, "expected JSON 404, status " + res.status);
		}
	}
	for (const path of ["/api/alerts", "/api/alerts/stats"]) {
		const res = await json(path, { method: "GET", headers: { cookie: hostCookie } });
		res.status === 200
			? ok("GET " + path + " 200")
			: bad("GET " + path, "status " + res.status);
	}
	const db = new DatabaseSync(join(workspaceDir, "data", "prismalens.db"), { readOnly: true });
	try {
		for (const table of ["events", "alerts", "incidents", "threads", "jobs", "change_events"]) {
			const { n } = db.prepare("SELECT count(*) AS n FROM " + table).get();
			if (n !== 0) bad(table, "expected no admission, found " + n);
			else ok(table + " empty after retired requests");
		}
	} finally {
		db.close();
	}

	const threads = await fetch(base + "/api/thread-records?limit=1", { headers: { cookie } });
	threads.status === 200 && Array.isArray((await threads.json()).data)
		? ok("authenticated GET /api/thread-records 200")
		: bad("authenticated GET /api/thread-records", `status ${threads.status}`);

	// --- unrunnable investigation refused server-side (#520) ------------------
	// Only the refusal: starting a run needs a harness binary on PATH, and this
	// gate asserts the opposite (a runnable machine fails its clean-machine
	// precondition), so both cannot share one `pl up`. The run path is covered
	// against real OpenCode by the `harness-admission` CI job.
	// The sequence itself lives in packages/@prismalens/engine/scripts/refusal-gate-check.mjs (#551);
	// what stays here is what is genuinely container-specific — a bare specifier
	// that resolves through the installed package, and a log that is a file.
	await assertRefusalGate({
		json,
		cookie,
		resolveExpected: () =>
			resolveHarnessSelection({ envHarness: process.env.PRISMALENS_HARNESS }),
		readLog: () => {
			try {
				return fs.readFileSync(bootLog, "utf8");
			} catch {
				return "";
			}
		},
		getLogOffset: () => {
			try {
				return fs.statSync(bootLog).size;
			} catch {
				return 0;
			}
		},
		ok,
		bad,
		prompt: "packed smoke refusal probe",
	});

	if (failed > 0) process.exit(1);
})().catch((error) => {
	console.error(`    FAIL probe threw — ${error?.stack ?? error}`);
	process.exit(1);
});
PROBE
PRISMALENS_SMOKE_BASE="http://127.0.0.1:$PORT" node "$HTTP_PROBE_MJS" "$UP_LOG" "$REFUSAL_GATE_LIB" "$BIN/pl" "$UP_DIR/workspace" || {
	echo "----- pl up log -----" >&2
	tail -60 "$UP_LOG" >&2
	fail "the pl up HTTP contract is broken"
}
rm -f "$HTTP_PROBE_MJS"

echo "==> pl reset refuses while pl up runs on the workspace (walk f34)"
set +e
RESET_OUT=$("$BIN/pl" reset --yes --home "$UP_DIR/workspace" 2>&1)
RESET_EXIT=$?
set -e
[ "$RESET_EXIT" -ne 0 ] || fail "pl reset --yes deleted a running workspace: $RESET_OUT"
case "$RESET_OUT" in
*"PrismaLens is running on this home"*) ;;
*) fail "pl reset failed without the running-workspace refusal: $RESET_OUT" ;;
esac
[ -f "$UP_DIR/workspace/data/prismalens.db" ] || fail "pl reset refused but the database is gone"
echo "    refused: $(echo "$RESET_OUT" | tail -1)"

echo "==> SIGTERM with a browser's change stream open exits within 5 s (walk f20)"
HOLDER_MJS="$SCRATCH/hold-live-stream.mjs"
cat > "$HOLDER_MJS" <<'HOLD'
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [base, plBin, workspace, openedFile] = process.argv.slice(2);
const pairOut = execFileSync(plBin, ["pair", "--start-runs", "--home", workspace], { encoding: "utf8" });
const token = pairOut.match(/\/pair#([^\s#]+)/)?.[1] ?? "";
const redeem = await fetch(`${base}/api/pairing/redeem`, {
	method: "POST",
	headers: { "content-type": "application/json", origin: base },
	body: JSON.stringify({ token, name: "live stream holder" }),
});
const cookie = (redeem.headers.getSetCookie() ?? [])
	.find((c) => c.startsWith("prismalens.device."))
	?.split(";")[0];
if (!cookie) throw new Error(`redeem ${redeem.status}: no device cookie`);
const res = await fetch(`${base}/api/live/changes`, { headers: { cookie } });
if (res.status !== 200) throw new Error(`/api/live/changes answered ${res.status}`);
writeFileSync(openedFile, "open");
for await (const _ of res.body ?? []) {
	// Hold the stream the way an open tab does; the server ends it.
}
HOLD
OPENED="$SCRATCH/live-stream-open"
node "$HOLDER_MJS" "http://127.0.0.1:$PORT" "$BIN/pl" "$UP_DIR/workspace" "$OPENED" > "$SCRATCH/holder.log" 2>&1 &
HOLDER_PID=$!
i=0
until [ -f "$OPENED" ] || [ "$i" -ge 30 ]; do
	kill -0 "$HOLDER_PID" 2>/dev/null || fail "the stream holder died: $(cat "$SCRATCH/holder.log")"
	i=$((i + 1))
	sleep 1
done
[ -f "$OPENED" ] || fail "the change stream never opened: $(cat "$SCRATCH/holder.log")"
kill -0 "$HOLDER_PID" 2>/dev/null || fail "the change stream closed before SIGTERM: $(cat "$SCRATCH/holder.log")"

kill -TERM "$UP_PID"
i=0
while kill -0 "$UP_PID" 2>/dev/null && [ "$i" -lt 50 ]; do
	i=$((i + 1))
	sleep 0.1
done
if kill -0 "$UP_PID" 2>/dev/null; then
	tail -20 "$UP_LOG" >&2
	fail "pl up was still running 5 s after SIGTERM with a change stream open"
fi
echo "    exited in about $((i / 10)).$((i % 10)) s"
kill "$HOLDER_PID" 2>/dev/null || true

stop_up

echo "SMOKE OK (node $(node --version))"
