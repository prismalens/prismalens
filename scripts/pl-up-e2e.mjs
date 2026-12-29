#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Boot `pl up` from the PACKED TARBALL for Playwright's `pl-up` project.
 *
 * The default e2e harness starts TWO servers — the API on 3001 and Vite on 3000 —
 * so a green run against it says nothing about whether `pl up` works: it never
 * exercises single-origin serving, the SPA fallback, or the copied first-party
 * closure. This runs the real artifact instead: pack it, install it into a
 * throwaway prefix exactly the way a user's `npm i -g prismalens` would, and
 * exec `pl up` against an empty workspace so the first-run journey is genuinely
 * first-run.
 *
 * Env:
 *   PRISMALENS_TARBALL   use this exact tarball instead of packing one (CI reuses
 *                        the artifact the packed-smoke gate already verified)
 *   PL_UP_REUSE_TARBALL  "1" to reuse whatever is already in dist-pack
 *   PL_UP_PORT          port to serve on (default 3100)
 *   PL_UP_PREFIX        install prefix (default a fresh mkdtemp)
 *
 * `pl up`'s stdout is also written to `<prefix>/pl-up.out`, so a spec can open
 * the startup link it printed, the way the operator does.
 */

import { execFileSync, spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installWithRetry } from "./lib/npm-install-retry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.PL_UP_PORT ?? "3100";

function tarball() {
	if (process.env.PRISMALENS_TARBALL) return process.env.PRISMALENS_TARBALL;
	const out = join(ROOT, "apps", "runtime", "dist-pack");
	// Pack by DEFAULT. Reusing a stale tarball would silently test yesterday's
	// artifact and report it as today's — the exact failure mode this harness
	// exists to catch. Reuse is an explicit opt-in.
	const reuse =
		process.env.PL_UP_REUSE_TARBALL === "1" &&
		existsSync(out) &&
		readdirSync(out).some((f) => f.endsWith(".tgz"));
	if (!reuse) {
		console.log("[pl-up-e2e] packing the tarball under test");
		execFileSync("node", [join(ROOT, "scripts", "pack-cli.mjs")], {
			windowsHide: true,
			cwd: ROOT,
			stdio: "inherit",
		});
	}
	const found = readdirSync(out).find((f) => f.endsWith(".tgz"));
	if (!found) throw new Error(`no tarball produced in ${out}`);
	return join(out, found);
}

const prefix =
	process.env.PL_UP_PREFIX ?? mkdtempSync(join(tmpdir(), "pl-up-e2e-"));
const workspace = join(prefix, "workspace");
mkdirSync(workspace, { recursive: true });

const tgz = tarball();
console.log(`[pl-up-e2e] installing ${tgz} into ${prefix}`);
// A global-style install: the same layout `npm i -g prismalens` produces, so the
// bin wiring and the bundled node_modules are exercised, not bypassed.
installWithRetry(
	"npm",
	[
		"install",
		"--prefix",
		prefix,
		"--no-audit",
		"--no-fund",
		"--loglevel=error",
		tgz,
	],
	{ stdio: "inherit" },
);

const bin = join(prefix, "node_modules", ".bin", "pl");
if (!existsSync(bin)) {
	if (!process.env.PL_UP_PREFIX)
		rmSync(prefix, { recursive: true, force: true });
	throw new Error(`pl bin not linked at ${bin}`);
}

console.log(
	`[pl-up-e2e] pl up on http://localhost:${PORT} (workspace ${workspace})`,
);
// Deliberately NOT `detached`. `pl up` forks a thread child per run, so
// the children must be reachable by one kill — and they are, because this
// wrapper is itself the group leader that Playwright spawns and then GROUP-kills
// on teardown. Putting `pl up` in its own group instead makes Playwright's kill
// miss it: the tests pass, the orphan keeps the port, and the run hangs at
// teardown until the outer timeout fires (observed as exit 124).
// Windows cannot spawn the .bin shim without a shell; the package's own `pl` entry is the
// same program, run by this node.
const pkg = join(prefix, "node_modules", "prismalens");
const [cmd, args] =
	process.platform === "win32"
		? [
				process.execPath,
				[
					join(
						pkg,
						JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).bin.pl,
					),
					"up",
					"--no-open",
				],
			]
		: [bin, ["up", "--no-open"]];
const child = spawn(cmd, args, {
	windowsHide: true,
	stdio: ["inherit", "pipe", "inherit"],
	env: {
		...process.env,
		// Keeps an exported `off`; otherwise a local run counts as internal (#1021).
		PRISMALENS_TELEMETRY: process.env.PRISMALENS_TELEMETRY || "internal",
		PRISMALENS_HOME: workspace,
		PRISMALENS_HOST: "127.0.0.1",
		PRISMALENS_PORT: PORT,
	},
});

const out = join(prefix, "pl-up.out");
child.stdout.on("data", (chunk) => {
	process.stdout.write(chunk);
	// Holds the startup link: owner-only, and no open handle left for cleanup's rmSync.
	appendFileSync(out, chunk, { mode: 0o600 });
});

let cleaned = false;
const cleanup = () => {
	if (cleaned) return;
	cleaned = true;
	try {
		child.kill("SIGKILL");
	} catch {
		// already gone
	}
	if (!process.env.PL_UP_PREFIX)
		rmSync(prefix, { recursive: true, force: true });
};
child.on("error", (error) => {
	console.error(`[pl-up-e2e] failed to start ${bin}: ${error.message}`);
	cleanup();
	process.exit(1);
});
process.on("exit", cleanup);
process.on("SIGINT", () => {
	cleanup();
	process.exit(130);
});
process.on("SIGTERM", () => {
	cleanup();
	process.exit(143);
});
child.on("exit", (code, signal) => {
	console.error(`[pl-up-e2e] pl up exited: code ${code}, signal ${signal}`);
	cleanup();
	process.exit(code ?? 1);
});
