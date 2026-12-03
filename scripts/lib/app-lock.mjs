// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The app tarball's third-party tree comes from a committed npm lock, so an upstream publish
 * cannot change what a release installs. pack-cli.mjs ships it in the tarball as
 * npm-shrinkwrap.json; the standalone and desktop builds install the tarball as a root project,
 * because npm 11 ignores the shrinkwrap of a tarball installed with `npm install -g`.
 *
 *   pnpm lock:app    update the lock after a dependency change (needs network)
 */

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const APP_LOCK = join(ROOT, "packages", "cli", "npm-shrinkwrap.json");
export const SHRINKWRAP = "npm-shrinkwrap.json";

/** Why `lock` cannot install `manifest`: its root no longer declares the same dependencies. */
export function lockStale(manifest, lock) {
	const root = lock?.packages?.[""];
	if (!root) return ["the lock has no root package entry"];
	const problems = [];
	const want = manifest.dependencies ?? {};
	const have = root.dependencies ?? {};
	for (const name of Object.keys({ ...want, ...have }).sort()) {
		if (want[name] !== have[name])
			problems.push(
				`${name}: package.json wants ${want[name] ?? "nothing"}, the lock has ${have[name] ?? "nothing"}`,
			);
	}
	const bundled = (list = []) => JSON.stringify([...list].sort());
	if (bundled(manifest.bundleDependencies) !== bundled(root.bundleDependencies))
		problems.push("bundleDependencies differ from the lock's");
	return problems;
}

/** The lock with its root at `manifest`'s version: a release stamps the version after the lock is written. */
export function lockFor(manifest, lock) {
	const out = structuredClone(lock);
	out.version = manifest.version;
	out.packages[""].version = manifest.version;
	return out;
}

/**
 * Writes the lock for the app staged at `stagingDir` to `lockPath`, running npm through
 * `run(command, args, cwd)`. npm starts from the lock already at `lockPath`, so only packages whose
 * range no longer admits their locked version move; the root keeps that lock's version.
 */
export function updateLock(stagingDir, lockPath, run) {
	const seeded = join(stagingDir, "package-lock.json");
	const previous = existsSync(lockPath)
		? JSON.parse(readFileSync(lockPath, "utf8"))
		: null;
	if (previous) writeFileSync(seeded, readFileSync(lockPath));
	run(
		"npm",
		[
			"install",
			"--package-lock-only",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
			"--loglevel=error",
		],
		stagingDir,
	);
	const fresh = JSON.parse(readFileSync(seeded, "utf8"));
	rmSync(seeded);
	const lock = previous ? lockFor(previous, fresh) : fresh;
	writeFileSync(lockPath, `${JSON.stringify(lock, null, "\t")}\n`);
}

/** Every installed package under `appDir`, keyed by its lockfile path (`node_modules/a/node_modules/b`). */
function installedTree(appDir) {
	const found = new Map();
	const walk = (dir) => {
		const modules = join(dir, "node_modules");
		if (!existsSync(modules)) return;
		for (const entry of readdirSync(modules, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
			const path = join(modules, entry.name);
			const pkgs = entry.name.startsWith("@")
				? readdirSync(path, { withFileTypes: true })
						.filter((e) => e.isDirectory())
						.map((e) => join(path, e.name))
				: [path];
			for (const pkg of pkgs) {
				const manifest = join(pkg, "package.json");
				if (!existsSync(manifest)) continue;
				const key = relative(appDir, pkg).split(sep).join("/");
				found.set(key, JSON.parse(readFileSync(manifest, "utf8")).version);
				walk(pkg);
			}
		}
	};
	walk(appDir);
	return found;
}

/**
 * How the tree npm installed under `appDir` differs from `lock`. A locked package may be absent
 * only when it is optional (another platform's build) or dev-only.
 */
export function treeDrift(appDir, lock) {
	const installed = installedTree(appDir);
	const problems = [];
	for (const [path, entry] of Object.entries(lock.packages)) {
		if (path === "") continue;
		const version = installed.get(path);
		if (version === undefined) {
			if (!entry.optional && !entry.dev && !entry.devOptional)
				problems.push(`${path}@${entry.version} is locked but not installed`);
		} else if (version !== entry.version)
			problems.push(
				`${path} installed ${version}, the lock has ${entry.version}`,
			);
	}
	for (const [path, version] of installed)
		if (!lock.packages[path])
			problems.push(`${path}@${version} is installed but not in the lock`);
	return problems;
}

/**
 * Unpacks `tarball` to `appDir` and installs its locked tree there with `npm` (a command and its
 * leading args), then fails on any drift from the shrinkwrap it carries. `unlocked` admits a
 * release packed before the lock existed, globally installed as resolved today.
 */
export function installApp(
	tarball,
	appDir,
	{ npm, install, env, unlocked = false },
) {
	const unpack = mkdtempSync(join(dirname(appDir), "unpack-"));
	// On stdin, never as a path: Git-Bash's GNU tar reads `D:\...` as a remote host.
	execFileSync("tar", ["-xzf", "-"], {
		cwd: unpack,
		input: readFileSync(tarball),
		stdio: ["pipe", "inherit", "inherit"],
	});
	renameSync(join(unpack, "package"), appDir);
	rmSync(unpack, { recursive: true, force: true });
	const lockPath = join(appDir, SHRINKWRAP);
	const locked = existsSync(lockPath);
	if (!locked && !unlocked)
		throw new Error(`${basename(tarball)} carries no ${SHRINKWRAP}`);
	if (!locked) {
		// A root project would resolve its bundled packages' own deps (0.5.1's agent SDK natives);
		// a global install leaves bundled packages as packed, as these releases were built.
		rmSync(appDir, { recursive: true, force: true });
		const prefix = join(dirname(appDir), ".g");
		install(
			npm.command,
			[
				...npm.args,
				"install",
				"-g",
				"--prefix",
				prefix,
				"--omit=dev",
				"--no-audit",
				"--no-fund",
				tarball,
			],
			{ env, stdio: "inherit" },
		);
		const installed = [
			join(prefix, "lib", "node_modules", "prismalens"),
			join(prefix, "node_modules", "prismalens"),
		].find((p) => existsSync(p));
		if (!installed)
			throw new Error(`npm installed no prismalens under ${prefix}`);
		renameSync(installed, appDir);
		rmSync(prefix, { recursive: true, force: true });
		return null;
	}
	const lock = JSON.parse(readFileSync(lockPath, "utf8"));
	// As a root project npm 11 would run `node-gyp rebuild` for any binding.gyp (better-sqlite3
	// ships prebuilds); no locked package declares a script, so none are skipped.
	const scripted = Object.entries(lock.packages)
		.filter(([path, entry]) => path && entry.hasInstallScript)
		.map(([path]) => path);
	if (scripted.length > 0)
		throw new Error(
			`locked packages need install scripts, which this build skips: ${scripted.join(", ")}`,
		);
	install(
		npm.command,
		[
			...npm.args,
			"install",
			"--omit=dev",
			"--ignore-scripts",
			"--no-audit",
			"--no-fund",
		],
		{ cwd: appDir, env, stdio: "inherit" },
	);
	// npm's own cache of the tree; a global install kept it outside the package.
	rmSync(join(appDir, "node_modules", ".package-lock.json"), { force: true });
	const drift = treeDrift(appDir, lock);
	if (drift.length > 0)
		throw new Error(
			`npm installed a tree that differs from ${SHRINKWRAP}:\n  ${drift.join("\n  ")}`,
		);
	return lock;
}
