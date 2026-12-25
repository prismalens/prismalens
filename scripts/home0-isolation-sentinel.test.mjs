// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TSX_IMPORT = pathToFileURL(
	createRequire(import.meta.url).resolve("tsx"),
).href;
const SENTINEL = join(ROOT, "scripts", "home-sentinel.mjs");
const SENTINEL_JSON = join(ROOT, "scripts", "home-sentinel.json");
const RUN_ROOT = join(ROOT, "scripts", "run-root.mjs");

const scratch = mkdtempSync(join(tmpdir(), "pl-home0-sentinel-"));
after(() => {
	rmSync(scratch, { recursive: true, force: true });
});

function runNode(script, args, extraEnv = {}) {
	return spawnSync(process.execPath, [script, ...args], {
		cwd: ROOT,
		env: { ...process.env, ...extraEnv },
		encoding: "utf8",
		timeout: 15_000,
		windowsHide: true,
	});
}

// Every workspace package that depends on vitest, found from disk so a new one cannot be missed.
const PACKAGES = ["packages", "packages/@prismalens"].flatMap((parent) =>
	readdirSync(join(ROOT, parent), { withFileTypes: true })
		.filter((d) => d.isDirectory() && !d.name.startsWith("@"))
		.map((d) => `${parent}/${d.name}`)
		.filter((pkg) => {
			const manifest = join(ROOT, pkg, "package.json");
			if (!existsSync(manifest)) return false;
			const json = JSON.parse(readFileSync(manifest, "utf8"));
			return "vitest" in { ...json.dependencies, ...json.devDependencies };
		}),
);

test("vitest.home.global.mts and vitest.home.setup.mts exist at repo root (§5)", () => {
	assert.equal(existsSync(join(ROOT, "vitest.home.global.mts")), true);
	assert.equal(existsSync(join(ROOT, "vitest.home.setup.mts")), true);
});

test("the package scan finds the api, desktop and config packages", () => {
	for (const pkg of [
		"packages/api",
		"packages/desktop",
		"packages/@prismalens/config",
	])
		assert.ok(PACKAGES.includes(pkg), `${pkg} not in ${PACKAGES.join(", ")}`);
});

for (const pkg of PACKAGES) {
	test(`${pkg}/vitest.config.ts runs the shared home setup in every setupFiles list (§5)`, () => {
		const cfgPath = join(ROOT, pkg, "vitest.config.ts");
		assert.equal(existsSync(cfgPath), true, `missing ${cfgPath}`);
		const text = readFileSync(cfgPath, "utf8");
		const lists = [...text.matchAll(/setupFiles:\s*\[([^\]]*)\]/g)].map(
			(m) => m[1],
		);
		assert.notEqual(lists.length, 0, `${cfgPath} has no setupFiles`);
		for (const list of lists)
			assert.match(list, /["'](\.\.\/)+vitest\.home\.setup\.mts["']/);
		assert.match(
			text,
			/globalSetup:\s*\[\s*["'](\.\.\/)+vitest\.home\.global\.mts["']/,
		);
	});
}

test("vitest.home.setup.mts points HOME, USERPROFILE, APPDATA, LOCALAPPDATA, the XDG dirs and os.homedir() at existing folders under the run root", () => {
	const root = mkdtempSync(join(scratch, "os-home-"));
	const keys = [
		"HOME",
		"USERPROFILE",
		"APPDATA",
		"LOCALAPPDATA",
		"XDG_CONFIG_HOME",
		"XDG_DATA_HOME",
		"XDG_STATE_HOME",
		"XDG_CACHE_HOME",
	];
	const probe = `import(${JSON.stringify(pathToFileURL(join(ROOT, "vitest.home.setup.mts")).href)}).then(async () => { const os = await import("node:os"); const keys = ${JSON.stringify(keys)}; console.log(JSON.stringify({ ...Object.fromEntries(keys.map((k) => [k, process.env[k]])), homedir: os.homedir() })); });`;
	const r = spawnSync(process.execPath, ["--import", TSX_IMPORT, "-e", probe], {
		cwd: ROOT,
		env: { ...process.env, PRISMALENS_TEST_ROOT: root },
		encoding: "utf8",
		timeout: 15_000,
		windowsHide: true,
	});
	assert.equal(r.status, 0, r.stderr);
	const got = JSON.parse(r.stdout.trim());
	const home = got.HOME;
	assert.match(home, /[\\/]os-home-[^\\/]+$/);
	assert.equal(dirname(home), root);
	assert.deepEqual(got, {
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, "AppData", "Roaming"),
		LOCALAPPDATA: join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CACHE_HOME: join(home, ".cache"),
		homedir: home,
	});
	for (const key of keys)
		assert.equal(existsSync(got[key]), true, `${key} ${got[key]} missing`);
});

test("vitest.home.setup.mts throws when PRISMALENS_TEST_ROOT is unset (§5)", () => {
	const env = { ...process.env };
	delete env.PRISMALENS_TEST_ROOT;
	const r = spawnSync(
		process.execPath,
		["--import", TSX_IMPORT, join(ROOT, "vitest.home.setup.mts")],
		{
			cwd: ROOT,
			env,
			encoding: "utf8",
			timeout: 15_000,
			windowsHide: true,
		},
	);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /PRISMALENS_TEST_ROOT/);
});

test("scripts/run-root.mjs sets PRISMALENS_TEST_ROOT and temp vars, forwards exit codes, and cleans up (§5)", () => {
	const env = { ...process.env };
	delete env.PRISMALENS_TEST_ROOT;
	const probe =
		'const fs = require("node:fs"); console.log(JSON.stringify({ root: process.env.PRISMALENS_TEST_ROOT, tmpdir: process.env.TMPDIR, temp: process.env.TEMP, tmp: process.env.TMP, tmpExists: fs.existsSync(process.env.TMP) })); process.exit(7);';
	const r = spawnSync(
		process.execPath,
		[RUN_ROOT, process.execPath, "-e", probe],
		{
			cwd: ROOT,
			env,
			encoding: "utf8",
			timeout: 15_000,
			windowsHide: true,
		},
	);
	assert.equal(r.status, 7, r.stderr);
	const info = JSON.parse(r.stdout.trim());
	assert.ok(info.root.includes("prismalens-test-"), info.root);
	assert.equal(info.tmpdir, join(info.root, "tmp"));
	assert.equal(info.temp, join(info.root, "tmp"));
	assert.equal(info.tmp, join(info.root, "tmp"));
	assert.equal(info.tmpExists, true);
	assert.equal(existsSync(info.root), false);
});

test("home-sentinel.mjs env creates ambient/* and temp dirs and prints exact env bindings (§6)", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-env-"));
	const r = runNode(SENTINEL, ["env", dir]);
	assert.equal(r.status, 0, r.stderr);

	const expected = {
		HOME: join(dir, "ambient", "home"),
		USERPROFILE: join(dir, "ambient", "home"),
		APPDATA: join(dir, "ambient", "appdata"),
		LOCALAPPDATA: join(dir, "ambient", "localappdata"),
		XDG_CONFIG_HOME: join(dir, "ambient", "xdg-config"),
		XDG_DATA_HOME: join(dir, "ambient", "xdg-data"),
		XDG_STATE_HOME: join(dir, "ambient", "xdg-state"),
		XDG_CACHE_HOME: join(dir, "ambient", "xdg-cache"),
		TMPDIR: join(dir, "temp"),
		TEMP: join(dir, "temp"),
		TMP: join(dir, "temp"),
	};
	const got = Object.fromEntries(
		r.stdout
			.trim()
			.split(/\r?\n/)
			.map((line) => {
				const at = line.indexOf("=");
				return [line.slice(0, at), line.slice(at + 1)];
			}),
	);
	assert.deepEqual(got, expected);
	assert.equal(existsSync(join(dir, "ambient", "home")), true);
	assert.equal(existsSync(join(dir, "ambient", "appdata")), true);
	assert.equal(existsSync(join(dir, "ambient", "localappdata")), true);
	assert.equal(existsSync(join(dir, "ambient", "xdg-config")), true);
	assert.equal(existsSync(join(dir, "ambient", "xdg-data")), true);
	assert.equal(existsSync(join(dir, "ambient", "xdg-state")), true);
	assert.equal(existsSync(join(dir, "ambient", "xdg-cache")), true);
	assert.equal(existsSync(join(dir, "temp")), true);
});

test("home-sentinel.mjs check exits 0 when clean and reports sorted strays, empty dirs, and 100-item cap (§6)", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-check-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);

	const clean = runNode(SENTINEL, ["check", dir]);
	assert.equal(clean.status, 0, clean.stderr);
	assert.equal(
		clean.stdout.trim(),
		`home sentinel: nothing outside the harness under ${dir}`,
	);

	mkdirSync(join(dir, "ambient", "home", "empty-dir"));
	writeFileSync(join(dir, "temp", "z-stray.txt"), "x");
	writeFileSync(join(dir, "ambient", "xdg-cache", "a-stray.txt"), "y");

	const dirty = runNode(SENTINEL, ["check", dir]);
	assert.equal(dirty.status, 1);
	const output = `${dirty.stdout}${dirty.stderr}`;
	assert.match(output, / {2}ambient\/home\/empty-dir\//);
	assert.match(output, / {2}ambient\/xdg-cache\/a-stray\.txt/);
	assert.match(output, / {2}temp\/z-stray\.txt/);

	for (let i = 0; i < 110; i++) {
		writeFileSync(join(dir, "temp", `bulk-${String(i).padStart(3, "0")}`), "x");
	}
	const capped = runNode(SENTINEL, ["check", dir]);
	assert.equal(capped.status, 1);
	const lines = `${capped.stdout}${capped.stderr}`
		.split(/\r?\n/)
		.filter((l) => l.startsWith("  "));
	assert.equal(lines.length, 100);
});

test("home-sentinel.mjs check accepts an empty AppData/Roaming and AppData/Local/Microsoft/Windows/PowerShell/ModuleAnalysisCache/<file>, and reports AppData/Local/prismalens/escape.txt as the line '  ambient/home/AppData/Local/prismalens/'", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-appdata-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);
	const appData = join(dir, "ambient", "home", "AppData");
	mkdirSync(join(appData, "Roaming"), { recursive: true });
	const cache = join(
		appData,
		"Local",
		"Microsoft",
		"Windows",
		"PowerShell",
		"ModuleAnalysisCache",
	);
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, "ModuleAnalysisCache-1"), "x");

	const clean = runNode(SENTINEL, ["check", dir]);
	assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
	assert.equal(
		clean.stdout.trim(),
		`home sentinel: nothing outside the harness under ${dir}`,
	);

	const strayFile = join(appData, "Local", "prismalens", "escape.txt");
	mkdirSync(dirname(strayFile), { recursive: true });
	writeFileSync(strayFile, "x");

	const dirty = runNode(SENTINEL, ["check", dir]);
	assert.notEqual(dirty.status, 0, `${dirty.stdout}${dirty.stderr}`);
	const lines = dirty.stderr.split(/\r?\n/).filter((l) => l.startsWith("  "));
	assert.deepEqual(lines, ["  ambient/home/AppData/Local/prismalens/"]);
});

test("home-sentinel.mjs check accepts AppData/Local/Microsoft/PowerShell/ModuleAnalysisCache and StartupProfileData-NonInteractive files with exit 0, and reports AppData/Local/Microsoft/prismalens/escape.txt as exactly the line '  ambient/home/AppData/Local/Microsoft/prismalens/'", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-pwsh7-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);
	const microsoft = join(
		dir,
		"ambient",
		"home",
		"AppData",
		"Local",
		"Microsoft",
	);
	const cache = join(microsoft, "PowerShell");
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, "ModuleAnalysisCache"), "x");
	writeFileSync(join(cache, "StartupProfileData-NonInteractive"), "x");

	const clean = runNode(SENTINEL, ["check", dir]);
	assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
	assert.equal(
		clean.stdout.trim(),
		`home sentinel: nothing outside the harness under ${dir}`,
	);

	const strayFile = join(microsoft, "prismalens", "escape.txt");
	mkdirSync(dirname(strayFile), { recursive: true });
	writeFileSync(strayFile, "x");

	const dirty = runNode(SENTINEL, ["check", dir]);
	assert.equal(dirty.status, 1, `${dirty.stdout}${dirty.stderr}`);
	const lines = dirty.stderr.split(/\r?\n/).filter((l) => l.startsWith("  "));
	assert.deepEqual(lines, [
		"  ambient/home/AppData/Local/Microsoft/prismalens/",
	]);
});

test("home-sentinel.mjs check accepts an empty AppData/Roaming alone with exit 0, and reports AppData/Roaming/prismalens/escape.txt as exactly the line '  ambient/home/AppData/Roaming/prismalens/' with a non-zero exit", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-roaming-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);
	const roaming = join(dir, "ambient", "home", "AppData", "Roaming");
	mkdirSync(roaming, { recursive: true });

	const empty = runNode(SENTINEL, ["check", dir]);
	assert.equal(empty.status, 0, `${empty.stdout}${empty.stderr}`);
	assert.equal(
		empty.stdout.trim(),
		`home sentinel: nothing outside the harness under ${dir}`,
	);

	const strayFile = join(roaming, "prismalens", "escape.txt");
	mkdirSync(dirname(strayFile), { recursive: true });
	writeFileSync(strayFile, "x");

	const dirty = runNode(SENTINEL, ["check", dir]);
	assert.equal(dirty.status, 1, `${dirty.stdout}${dirty.stderr}`);
	const lines = dirty.stderr.split(/\r?\n/).filter((l) => l.startsWith("  "));
	assert.deepEqual(lines, ["  ambient/home/AppData/Roaming/prismalens/"]);
});

test("home-sentinel.mjs check honors exact exception subtrees in home-sentinel.json and rejects sibling strays (§6)", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-exc-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);
	const exceptions = JSON.parse(readFileSync(SENTINEL_JSON, "utf8"));
	assert.equal(Array.isArray(exceptions), true);
	const first = exceptions[0];
	assert.equal(typeof first.path, "string");
	assert.equal(typeof first.owner, "string");

	const allowedNested = join(dir, ...first.path.split("/"), "nested.txt");
	mkdirSync(dirname(allowedNested), { recursive: true });
	writeFileSync(allowedNested, "ok");

	const clean = runNode(SENTINEL, ["check", dir]);
	assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);

	const sibling = join(dir, `${first.path}-sibling`);
	mkdirSync(dirname(sibling), { recursive: true });
	writeFileSync(sibling, "stray");

	const dirty = runNode(SENTINEL, ["check", dir]);
	assert.equal(dirty.status, 1);
	assert.ok(
		`${dirty.stdout}${dirty.stderr}`.includes(`  ${first.path}-sibling`),
	);
});

test("home-sentinel.mjs seed and prove verify ambient and temp escapes fail it and fail when already dirty (§6)", () => {
	const dir = mkdtempSync(join(scratch, "sentinel-prove-"));
	assert.equal(runNode(SENTINEL, ["env", dir]).status, 0);

	const proveOk = runNode(SENTINEL, ["prove", dir]);
	assert.equal(proveOk.status, 0, `${proveOk.stdout}${proveOk.stderr}`);
	assert.ok(
		proveOk.stdout.includes("home sentinel: the seeded ambient escape"),
		proveOk.stdout,
	);
	assert.ok(
		proveOk.stdout.includes("home sentinel: the seeded temp escape"),
		proveOk.stdout,
	);
	assert.equal(
		existsSync(join(dir, "ambient", "home", ".prismalens-escape")),
		false,
	);
	assert.equal(existsSync(join(dir, "temp", ".prismalens-escape")), false);

	const seeded = runNode(SENTINEL, ["seed", dir, "ambient"]);
	assert.equal(seeded.status, 0, seeded.stderr);
	assert.match(seeded.stdout, /^seeded /);

	const proveDirty = runNode(SENTINEL, ["prove", dir]);
	assert.equal(proveDirty.status, 1);
});

test(".github/workflows/ci.yml wires home-sentinel in test & installer and run-root in lint (§6)", () => {
	const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
	assert.match(ci, /home-sentinel\.mjs env/);
	assert.match(ci, /home-sentinel\.mjs prove/);
	assert.match(ci, /run-root\.mjs/);
});
