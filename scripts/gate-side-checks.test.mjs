// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/** The side-check runner's argument handling and per-platform scope (#920). */
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(join(tmpdir(), "gate-side-checks-test-"));
after(() => rmSync(tempDir, { recursive: true, force: true }));

/** A preload that makes the runner believe it is on `platform`. */
function asPlatform(platform) {
	const file = join(tempDir, `preload-${platform}.mjs`);
	writeFileSync(
		file,
		`Object.defineProperty(process, "platform", { value: "${platform}" });\n`,
	);
	return pathToFileURL(file).href;
}

function runChecks(args, platform, env) {
	return spawnSync(
		process.execPath,
		[
			...(platform ? ["--import", asPlatform(platform)] : []),
			"scripts/gate-side-checks.mjs",
			...args,
		],
		{ cwd: ROOT, encoding: "utf8", ...(env && { env }) },
	);
}

test("nextPatch returns the next patch for a stable version", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { nextPatch } from "./scripts/gate-side-checks.mjs"; console.log(nextPatch("0.6.0"));',
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "0.6.1");
});
test("nextPatch returns the next patch for a nightly version", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { nextPatch } from "./scripts/gate-side-checks.mjs"; console.log(nextPatch("0.6.0-nightly.20261213.9005"));',
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "0.6.1");
});
test("stable versions expect release telemetry", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { expectedBuild } from "./scripts/gate-side-checks.mjs"; console.log(expectedBuild("0.6.0"));',
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "release");
});
test("nightly versions expect dev telemetry", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { expectedBuild } from "./scripts/gate-side-checks.mjs"; console.log(expectedBuild("0.6.0-nightly.20261213.9005"));',
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "dev");
});
test("release candidates expect dev telemetry", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { expectedBuild } from "./scripts/gate-side-checks.mjs"; console.log(expectedBuild("0.6.0-rc.1"));',
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), "dev");
});

test("install_active accepts stable release telemetry", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
		import { checkInstallActive } from "./scripts/gate-side-checks.mjs";
		checkInstallActive({ distinct_id: "internal-123", timestamp: "2026-12-13T00:00:00.000Z", properties: { build: "release", run_mode: "npm" } }, "0.6.0");
	`,
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
});

test("install_active accepts nightly dev telemetry", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
		import { checkInstallActive } from "./scripts/gate-side-checks.mjs";
		checkInstallActive({ distinct_id: "internal-123", timestamp: "2026-12-13T00:00:00.000Z", properties: { build: "dev", run_mode: "npm" } }, "0.6.0-nightly.20261213.9020");
	`,
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
});

test("install_active rejects release telemetry for a nightly", () => {
	const result = spawnSync(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			`
		import assert from "node:assert/strict";
		import { checkInstallActive } from "./scripts/gate-side-checks.mjs";
		assert.throws(() => checkInstallActive({ distinct_id: "internal-123", timestamp: "2026-12-13T00:00:00.000Z", properties: { build: "release", run_mode: "npm" } }, "0.6.0-nightly.20261213.9020"), { name: "Error", message: "install_active build=release, not dev" });
	`,
		],
		{ cwd: ROOT, encoding: "utf8" },
	);
	assert.equal(result.status, 0, result.stderr);
});

test("--only rollback and optout are N/A on Windows and macOS: no SKIP, no FAIL, exit 0", () => {
	for (const platform of ["win32", "darwin"]) {
		for (const name of ["rollback", "optout"]) {
			const res = runChecks(["--only", name, "--no-skip"], platform);
			assert.equal(res.status, 0, res.stderr);
			assert.match(
				res.stdout,
				new RegExp(`^N/A\\s+${name}\\s+N/A: .*systemd-only`, "m"),
			);
			assert.equal(/^SKIP/m.test(res.stdout), false);
			assert.equal(res.stdout.includes("FAIL"), false);
		}
	}
});

test("--only with a name it does not know exits 1 and names the known checks", () => {
	const res = runChecks(["--only", "bogus"]);
	assert.equal(res.status, 1);
	assert.match(
		res.stderr,
		/--only takes telemetry, update, lock, reset, hosts, upgrade, rollback, optout/,
	);
});

test("--help lists every check and --no-skip", () => {
	const res = runChecks(["--help"]);
	assert.equal(res.status, 0);
	for (const word of ["telemetry", "rollback", "optout", "--no-skip"])
		assert.ok(res.stdout.includes(word), word);
});

const tmpEnv = (dir) => ({
	...process.env,
	TMPDIR: dir,
	TEMP: dir,
	TMP: dir,
});

for (const char of ["^", "%"]) {
	test(`on Windows a TEMP containing ${char} fails before any sandbox with the message naming it`, () => {
		const dir = join(tempDir, `bad${char}temp`);
		mkdirSync(dir, { recursive: true });
		const res = runChecks(["--only", "telemetry"], "win32", tmpEnv(dir));
		assert.equal(res.status, 1, res.stdout + res.stderr);
		assert.ok(
			res.stderr.includes(
				`TEMP (${dir}) has ^ or % in it; set TEMP to a path without them.`,
			),
			res.stderr,
		);
		assert.deepEqual(readdirSync(dir), []);
	});
}

/** A fake release (archive plus the launcher pinning it) so the runner reaches its npm bootstrap offline. */
function fakeRelease(name) {
	const dir = join(tempDir, name);
	mkdirSync(join(dir, "package"), { recursive: true });
	const archive = join(dir, `prismalens-0.0.0-test-win32-${process.arch}.zip`);
	writeFileSync(archive, "archive");
	const sha256 = createHash("sha256")
		.update(readFileSync(archive))
		.digest("hex");
	writeFileSync(
		join(dir, "package", "package.json"),
		JSON.stringify({
			version: "0.0.0-test",
			prismalens: {
				release: { sha256: { [`win32-${process.arch}`]: sha256 } },
			},
		}),
	);
	execFileSync("tar", ["-czf", "launcher.tgz", "package"], { cwd: dir });
	const temp = join(dir, "temp");
	mkdirSync(temp);
	return {
		dir,
		temp,
		args: [
			"--archive",
			archive,
			"--launcher",
			join(dir, "launcher.tgz"),
			"--only",
			"telemetry",
		],
	};
}

/** Runs the runner as win32 with `npmDir` (holding an npm.cmd) first on PATH. */
function runBootstrap(name, npmDirName) {
	const rel = fakeRelease(name);
	const npmDir = join(rel.dir, npmDirName);
	mkdirSync(npmDir);
	writeFileSync(join(npmDir, "npm.cmd"), "@echo off\r\n");
	const pathKey = Object.keys(process.env).find(
		(k) => k.toUpperCase() === "PATH",
	);
	const extKey =
		Object.keys(process.env).find((k) => k.toUpperCase() === "PATHEXT") ??
		"PATHEXT";
	// Lowercase and single-entry: cross-spawn splits PATHEXT on the host's delimiter and matches case-sensitively off Windows.
	const env = {
		...tmpEnv(rel.temp),
		[pathKey]: npmDir + delimiter + process.env[pathKey],
		[extKey]: ".cmd",
	};
	const unsafe = env[pathKey]
		.split(";")
		.filter((entry) => /[\^%]/.test(entry))
		.join("; ");
	return { npmDir, unsafe, res: runChecks(rel.args, "win32", env) };
}

for (const char of ["^", "%"]) {
	test(`on Windows the bootstrap npm install names an npm on a PATH entry containing ${char}`, () => {
		const { npmDir, unsafe, res } = runBootstrap(
			`boot-${char === "^" ? "caret" : "percent"}`,
			`npm${char}dir`,
		);
		assert.equal(res.status, 1, res.stdout + res.stderr);
		assert.ok(unsafe.includes(npmDir), unsafe);
		assert.ok(
			res.stderr.includes(
				`npm cannot start: The command and the file it resolves to cannot contain ^ or % on Windows. PATH has ${unsafe}; remove them or put npm on a path without ^ or %.`,
			),
			res.stderr,
		);
	});
}

test("on Windows a TEMP and PATH without ^ or % reach the bootstrap and raise no ^ or % diagnostic", () => {
	const { res } = runBootstrap("bootclean", "npmdir");
	assert.match(res.stdout, /^\[gate\] installing the launcher 0\.0\.0-test, /m);
	assert.equal(res.stderr.includes("has ^ or % in it"), false, res.stderr);
	assert.equal(res.stderr.includes("cannot contain ^ or %"), false, res.stderr);
});
