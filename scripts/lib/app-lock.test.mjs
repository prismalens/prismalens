// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tests the app lock checks in scripts/lib/app-lock.mjs: a release installs the committed
// npm-shrinkwrap.json tree, so an upstream publish (standardwebhooks 1.4.0 via svix adding
// @stablelib/*) cannot change what ships.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { installApp, lockFor, lockStale, treeDrift } from "./app-lock.mjs";

const scratch = [];
after(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function tempDir() {
	const dir = mkdtempSync(join(tmpdir(), "app-lock-test-"));
	scratch.push(dir);
	return dir;
}

function writeJson(path, value) {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value));
}

/** Installs `name@version` under `dir/node_modules/<name>`. */
function installPackage(dir, name, version) {
	writeJson(join(dir, "node_modules", ...name.split("/"), "package.json"), {
		name,
		version,
	});
}

/** A lock whose packages are `{ "node_modules/x": version | entry }`. */
function lockOf(packages, root = {}) {
	const entries = { "": { name: "prismalens", version: "1.0.0", ...root } };
	for (const [path, entry] of Object.entries(packages))
		entries[path] = typeof entry === "string" ? { version: entry } : entry;
	return {
		name: "prismalens",
		version: "1.0.0",
		lockfileVersion: 3,
		packages: entries,
	};
}

const SVIX_LOCK = lockOf({
	"node_modules/svix": "1.0.0",
	"node_modules/standardwebhooks": "1.3.0",
});

/** An npm tarball: everything under `package/`, packed with the system tar from its own dir. */
function makeTarball(files) {
	const dir = tempDir();
	for (const [name, body] of Object.entries(files))
		writeJson(join(dir, "package", name), body);
	execFileSync("tar", ["-czf", "app.tgz", "package"], { cwd: dir });
	return join(dir, "app.tgz");
}

const MANIFEST = { name: "prismalens", version: "1.0.0" };

// lockStale

test("lockStale reports nothing when the lock declares the manifest's dependencies", () => {
	const manifest = {
		...MANIFEST,
		dependencies: { svix: "^1.0.0", zod: "4.1.0" },
	};
	const lock = lockOf({}, { dependencies: { svix: "^1.0.0", zod: "4.1.0" } });
	assert.deepEqual(lockStale(manifest, lock), []);
});

test("lockStale names a dependency whose range changed", () => {
	const manifest = { ...MANIFEST, dependencies: { svix: "^1.1.0" } };
	const lock = lockOf({}, { dependencies: { svix: "^1.0.0" } });
	assert.deepEqual(lockStale(manifest, lock), [
		"svix: package.json wants ^1.1.0, the lock has ^1.0.0",
	]);
});

test("lockStale names a dependency the lock lacks and one the manifest dropped", () => {
	const manifest = {
		...MANIFEST,
		dependencies: { added: "1.0.0", kept: "2.0.0" },
	};
	const lock = lockOf(
		{},
		{ dependencies: { dropped: "3.0.0", kept: "2.0.0" } },
	);
	assert.deepEqual(lockStale(manifest, lock), [
		"added: package.json wants 1.0.0, the lock has nothing",
		"dropped: package.json wants nothing, the lock has 3.0.0",
	]);
});

test("lockStale treats bundleDependencies as a set, not a list", () => {
	const manifest = {
		...MANIFEST,
		bundleDependencies: ["@prismalens/api", "@prismalens/ui"],
	};
	const lock = lockOf(
		{},
		{ bundleDependencies: ["@prismalens/ui", "@prismalens/api"] },
	);
	assert.deepEqual(lockStale(manifest, lock), []);
});

test("lockStale reports a different bundleDependencies set", () => {
	const manifest = {
		...MANIFEST,
		bundleDependencies: ["@prismalens/api", "@prismalens/ui"],
	};
	const lock = lockOf({}, { bundleDependencies: ["@prismalens/api"] });
	assert.deepEqual(lockStale(manifest, lock), [
		"bundleDependencies differ from the lock's",
	]);
});

test("lockStale reports a lock with no root package entry", () => {
	assert.deepEqual(lockStale(MANIFEST, { lockfileVersion: 3, packages: {} }), [
		"the lock has no root package entry",
	]);
});

// lockFor

test("lockFor stamps the manifest's version on the lock and its root, leaving the input untouched", () => {
	const lock = lockOf({ "node_modules/svix": "1.0.0" });
	const stamped = lockFor({ ...MANIFEST, version: "2.5.0-nightly.3" }, lock);
	assert.equal(stamped.version, "2.5.0-nightly.3");
	assert.equal(stamped.packages[""].version, "2.5.0-nightly.3");
	assert.deepEqual(stamped.packages["node_modules/svix"], { version: "1.0.0" });
	assert.equal(lock.version, "1.0.0");
	assert.equal(lock.packages[""].version, "1.0.0");
});

// treeDrift

test("treeDrift reports nothing when the installed tree is the locked one", () => {
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	installPackage(app, "standardwebhooks", "1.3.0");
	assert.deepEqual(treeDrift(app, SVIX_LOCK), []);
});

test("treeDrift names a package installed that the lock lacks (standardwebhooks 1.4.0 pulling @stablelib/base64)", () => {
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	installPackage(app, "standardwebhooks", "1.3.0");
	installPackage(app, "@stablelib/base64", "1.0.1");
	assert.deepEqual(treeDrift(app, SVIX_LOCK), [
		"node_modules/@stablelib/base64@1.0.1 is installed but not in the lock",
	]);
});

test("treeDrift names a package installed at another version than the lock's", () => {
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	installPackage(app, "standardwebhooks", "1.4.0");
	assert.deepEqual(treeDrift(app, SVIX_LOCK), [
		"node_modules/standardwebhooks installed 1.4.0, the lock has 1.3.0",
	]);
});

test("treeDrift names a required locked package that is not installed", () => {
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	assert.deepEqual(treeDrift(app, SVIX_LOCK), [
		"node_modules/standardwebhooks@1.3.0 is locked but not installed",
	]);
});

test("treeDrift lets an optional platform package, a dev one and a devOptional one be absent", () => {
	const lock = lockOf({
		"node_modules/svix": "1.0.0",
		"node_modules/@esbuild/linux-x64": { version: "0.25.0", optional: true },
		"node_modules/vitest": { version: "3.0.0", dev: true },
		"node_modules/fsevents": { version: "2.3.3", devOptional: true },
	});
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	assert.deepEqual(treeDrift(app, lock), []);
});

test("treeDrift still checks an optional package that is installed", () => {
	const lock = lockOf({
		"node_modules/@esbuild/linux-x64": { version: "0.25.0", optional: true },
	});
	const app = tempDir();
	installPackage(app, "@esbuild/linux-x64", "0.26.0");
	assert.deepEqual(treeDrift(app, lock), [
		"node_modules/@esbuild/linux-x64 installed 0.26.0, the lock has 0.25.0",
	]);
});

test("treeDrift keys a nested package by its forward-slash lockfile path", () => {
	const lock = lockOf({
		"node_modules/a": "1.0.0",
		"node_modules/a/node_modules/b": "2.0.0",
	});
	const app = tempDir();
	installPackage(app, "a", "1.0.0");
	installPackage(join(app, "node_modules", "a"), "b", "2.1.0");
	assert.deepEqual(treeDrift(app, lock), [
		"node_modules/a/node_modules/b installed 2.1.0, the lock has 2.0.0",
	]);
});

test("treeDrift ignores dot directories and directories without a package.json", () => {
	const lock = lockOf({ "node_modules/svix": "1.0.0" });
	const app = tempDir();
	installPackage(app, "svix", "1.0.0");
	installPackage(app, ".cache-pkg", "9.9.9");
	mkdirSync(join(app, "node_modules", "empty-dir"), { recursive: true });
	mkdirSync(join(app, "node_modules", "@scope-only", "no-manifest"), {
		recursive: true,
	});
	assert.deepEqual(treeDrift(app, lock), []);
});

// installApp

const NPM = { command: "npm-cmd", args: ["--prefix-flag"] };

test("installApp installs from the shipped lock with npm's skip flags, drops npm's tree cache and returns the lock", () => {
	const lock = lockOf({ "node_modules/svix": "1.0.0" });
	const tarball = makeTarball({
		"npm-shrinkwrap.json": lock,
		"package.json": MANIFEST,
	});
	const appDir = join(tempDir(), "app");
	const env = { MARKER: "yes" };
	const calls = [];
	const result = installApp(tarball, appDir, {
		npm: NPM,
		env,
		install: (command, args, options) => {
			calls.push({ command, args, options });
			installPackage(appDir, "svix", "1.0.0");
			writeJson(join(appDir, "node_modules", ".package-lock.json"), {});
		},
	});
	assert.deepEqual(result, lock);
	assert.deepEqual(calls, [
		{
			command: "npm-cmd",
			args: [
				"--prefix-flag",
				"install",
				"--omit=dev",
				"--ignore-scripts",
				"--no-audit",
				"--no-fund",
			],
			options: { cwd: appDir, env, stdio: "inherit" },
		},
	]);
	assert.equal(
		existsSync(join(appDir, "node_modules", ".package-lock.json")),
		false,
	);
	assert.equal(
		existsSync(join(appDir, "node_modules", "svix", "package.json")),
		true,
	);
});

test("installApp fails when npm installed a package the shipped lock does not carry", () => {
	const tarball = makeTarball({
		"npm-shrinkwrap.json": SVIX_LOCK,
		"package.json": MANIFEST,
	});
	const appDir = join(tempDir(), "app");
	assert.throws(
		() =>
			installApp(tarball, appDir, {
				npm: NPM,
				install: () => {
					installPackage(appDir, "svix", "1.0.0");
					installPackage(appDir, "standardwebhooks", "1.3.0");
					installPackage(appDir, "@stablelib/base64", "1.0.1");
				},
			}),
		{
			name: "Error",
			message:
				"npm installed a tree that differs from npm-shrinkwrap.json:\n  node_modules/@stablelib/base64@1.0.1 is installed but not in the lock",
		},
	);
});

test("installApp lists every drift problem, one per line", () => {
	const tarball = makeTarball({
		"npm-shrinkwrap.json": SVIX_LOCK,
		"package.json": MANIFEST,
	});
	const appDir = join(tempDir(), "app");
	assert.throws(
		() =>
			installApp(tarball, appDir, {
				npm: NPM,
				install: () => installPackage(appDir, "standardwebhooks", "1.4.0"),
			}),
		{
			name: "Error",
			message:
				"npm installed a tree that differs from npm-shrinkwrap.json:\n  node_modules/svix@1.0.0 is locked but not installed\n  node_modules/standardwebhooks installed 1.4.0, the lock has 1.3.0",
		},
	);
});

test("installApp refuses a tarball without npm-shrinkwrap.json before running npm", () => {
	const tarball = makeTarball({ "package.json": MANIFEST });
	const appDir = join(tempDir(), "app");
	let installs = 0;
	assert.throws(
		() =>
			installApp(tarball, appDir, {
				npm: NPM,
				install: () => {
					installs += 1;
				},
			}),
		{ name: "Error", message: "app.tgz carries no npm-shrinkwrap.json" },
	);
	assert.equal(installs, 0);
});

// A release packed before the lock existed is installed with `npm install -g` into a scratch
// prefix, so its bundled packages stay as packed, then moved to appDir.
for (const [layout, segments] of [
	["POSIX", ["lib", "node_modules", "prismalens"]],
	["Windows", ["node_modules", "prismalens"]],
]) {
	test(`installApp installs a tarball without a lock globally when unlocked (${layout} prefix layout), moves it to appDir and returns null`, () => {
		const tarball = makeTarball({ "package.json": MANIFEST });
		const root = tempDir();
		const appDir = join(root, "app");
		const prefix = join(root, ".g");
		const env = { MARKER: "yes" };
		const calls = [];
		let appDirExistedAtInstall;
		const result = installApp(tarball, appDir, {
			npm: NPM,
			env,
			unlocked: true,
			install: (command, args, options) => {
				calls.push({ command, args, options });
				appDirExistedAtInstall = existsSync(appDir);
				const pkg = join(prefix, ...segments);
				writeJson(join(pkg, "package.json"), {
					name: "prismalens",
					version: "0.5.1",
				});
				installPackage(pkg, "bundled-dep", "3.2.1");
			},
		});
		assert.equal(result, null);
		assert.deepEqual(calls, [
			{
				command: "npm-cmd",
				args: [
					"--prefix-flag",
					"install",
					"-g",
					"--prefix",
					prefix,
					"--omit=dev",
					"--no-audit",
					"--no-fund",
					tarball,
				],
				options: { env, stdio: "inherit" },
			},
		]);
		assert.equal(appDirExistedAtInstall, false);
		assert.deepEqual(
			JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")),
			{ name: "prismalens", version: "0.5.1" },
		);
		assert.deepEqual(
			JSON.parse(
				readFileSync(
					join(appDir, "node_modules", "bundled-dep", "package.json"),
					"utf8",
				),
			),
			{ name: "bundled-dep", version: "3.2.1" },
		);
		assert.equal(existsSync(prefix), false);
	});
}

test("installApp fails naming the prefix when an unlocked global install left no prismalens", () => {
	const tarball = makeTarball({ "package.json": MANIFEST });
	const root = tempDir();
	const appDir = join(root, "app");
	const prefix = join(root, ".g");
	assert.throws(
		() =>
			installApp(tarball, appDir, {
				npm: NPM,
				unlocked: true,
				install: () => {
					installPackage(join(prefix, "lib"), "something-else", "1.0.0");
				},
			}),
		{
			name: "Error",
			message: `npm installed no prismalens under ${prefix}`,
		},
	);
});

test("installApp refuses a lock whose packages need install scripts and names them", () => {
	const lock = lockOf({
		"node_modules/svix": "1.0.0",
		"node_modules/native-a": { version: "1.0.0", hasInstallScript: true },
		"node_modules/native-b": { version: "2.0.0", hasInstallScript: true },
	});
	const tarball = makeTarball({
		"npm-shrinkwrap.json": lock,
		"package.json": MANIFEST,
	});
	const appDir = join(tempDir(), "app");
	let installs = 0;
	assert.throws(
		() =>
			installApp(tarball, appDir, {
				npm: NPM,
				install: () => {
					installs += 1;
				},
			}),
		{
			name: "Error",
			message:
				"locked packages need install scripts, which this build skips: node_modules/native-a, node_modules/native-b",
		},
	);
	assert.equal(installs, 0);
});
