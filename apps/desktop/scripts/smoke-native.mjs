#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * This OS's native installer as a user meets it (#1239): its packed stamp and version metadata,
 * a silent install, the app opened to its first screen, no launcher of its own beside the package's,
 * then an uninstall that removes only what it shipped.
 *   node scripts/smoke-native.mjs <installer> <out.png>
 * Windows: the NSIS .exe; macOS: the .dmg; Linux (sudo, under xvfb): the .deb.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireDisposableWindowsRunner } from "../../../scripts/lib/desktop-control.mjs";
import { ownRunRoot } from "../../../scripts/lib/run-root.mjs";
import { resolveWindowsPowerShell } from "../../runtime/src/host/config/utils/windows-powershell.ts";
import {
	checkTraySmoke,
	NOTIFICATION_ENV,
	notificationProof,
	smokeLifecycle,
} from "./smoke-lifecycle.mjs";

requireDisposableWindowsRunner();
const [installerArg, outArg] = process.argv.slice(2);
if (!installerArg || !outArg)
	throw new Error("usage: smoke-native.mjs <installer> <out.png>");
const installer = resolve(installerArg);
const out = resolve(outArg);
const here = fileURLToPath(new URL(".", import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "../package.json"), "utf8"));
const version = pkg.version;
const base = version.split("-")[0];
const scratch = ownRunRoot().root;
const workspace = join(scratch, "workspace");
const lifecycleWorkspace = join(scratch, "lifecycle");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = false;
const check = (ok, what) => {
	console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
	if (!ok) failed = true;
};
// With stdio: "inherit" execFileSync returns null: such a call shows its output and returns "".
const run = (cmd, args, opts = {}) =>
	(execFileSync(cmd, args, { encoding: "utf8", ...opts }) ?? "").trim();
const powershell = (script) =>
	run(resolveWindowsPowerShell(), [
		"-NoProfile",
		"-NonInteractive",
		"-Command",
		script,
	]);
// PrismaLens's Apps & features entries, one `expr` line each; a fresh account has no Uninstall key.
const uninstallEntries = (expr) =>
	powershell(
		`$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; if (Test-Path $k) { Get-ChildItem $k | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -like 'PrismaLens*' } | ForEach-Object { ${expr} } }`,
	);

// The smoke installs and removes the app: on a machine that already has it, it would take that copy.
const refuseOver = (present, what) => {
	if (present)
		throw new Error(
			`${what} is already installed; remove it before running the smoke`,
		);
};

async function rendered(open, notification) {
	rmSync(out, { force: true });
	const child = open({
		...process.env,
		PRISMALENS_DESKTOP_SMOKE: out,
		PRISMALENS_DESKTOP_SMOKE_LAUNCHER: "1",
		PRISMALENS_HOME: workspace,
		PRISMALENS_TELEMETRY: "off",
		...(notification ? NOTIFICATION_ENV : {}),
	});
	await notification?.send();
	const deadline = Date.now() + 180_000;
	while (
		!(existsSync(out) && statSync(out).size > 10_000) &&
		Date.now() < deadline
	)
		await wait(1000);
	check(
		existsSync(out) && statSync(out).size > 10_000,
		`the installed app rendered ${basename(out)}`,
	);
	const lock = join(workspace, "run", "prismalens.lock");
	for (let i = 0; i < 30 && existsSync(lock); i++) await wait(1000);
	check(!existsSync(lock), "the app quit and released its workspace");
	await wait(3000);
	return child;
}

const stampOf = (text) => {
	try {
		return JSON.parse(text).kind ?? null;
	} catch {
		return null;
	}
};

async function windows() {
	const programs = join(
		process.env.APPDATA,
		"Microsoft",
		"Windows",
		"Start Menu",
		"Programs",
	);
	const scriptLnk = join(programs, "PrismaLens.lnk");
	const ownLnk = join(programs, "PrismaLens", "PrismaLens.lnk");
	const hadScriptLnk = existsSync(scriptLnk);
	const checkLauncher = (stage) => {
		const present = existsSync(scriptLnk);
		check(
			present === hadScriptLnk,
			`${stage}: ${scriptLnk} present before=${hadScriptLnk}, now=${present}`,
		);
		if (present && !hadScriptLnk) {
			const target = powershell(
				`(New-Object -ComObject WScript.Shell).CreateShortcut('${scriptLnk.replaceAll("'", "''")}').TargetPath`,
			);
			console.log(
				`Unexpected shortcut created ${statSync(scriptLnk).birthtime.toISOString()} targets ${target}`,
			);
		}
	};
	refuseOver(
		uninstallEntries("$_.DisplayName") !== "",
		"PrismaLens (Apps & features)",
	);
	// electron-builder's AppInfo.updaterCacheDirName: the package name sanitized, plus "-updater".
	const updaterCache = join(
		process.env.LOCALAPPDATA,
		"@prismalensdesktop-updater",
	);
	// The uninstall below removes it whole, so one that predates this run is left untouched.
	if (existsSync(updaterCache))
		throw new Error(
			`${updaterCache} already exists; run the smoke on a disposable runner`,
		);
	const exeInfo = powershell(
		`$v = (Get-Item '${installer}').VersionInfo; "$($v.ProductVersion)|$($v.FileVersion)|$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart).$($v.FilePrivatePart)"`,
	).split("|");
	check(
		exeInfo[0] === version,
		`installer ProductVersion is ${version} (${exeInfo[0]})`,
	);
	check(
		exeInfo[1] === version,
		`installer FileVersion is ${version} (${exeInfo[1]})`,
	);
	check(
		exeInfo[2] === `${base}.0`,
		`installer fixed version is ${base}.0 (${exeInfo[2]})`,
	);

	// The destination guard: a non-empty folder that isn't a previous install is refused untouched.
	const foreign = join(scratch, "foreign");
	mkdirSync(foreign);
	writeFileSync(join(foreign, "sentinel.txt"), "mine");
	const refused = spawnSync(installer, ["/S", `/D=${foreign}`], {
		stdio: "inherit",
	});
	check(
		refused.status !== 0,
		`install into a non-empty foreign folder exits non-zero (${refused.status})`,
	);
	check(
		readFileSync(join(foreign, "sentinel.txt"), "utf8") === "mine" &&
			!existsSync(join(foreign, "PrismaLens.exe")),
		"and leaves that folder as it was",
	);

	const installed = spawnSync(installer, ["/S"], { stdio: "inherit" });
	check(installed.status === 0, `silent install exits 0 (${installed.status})`);
	const reg = powershell(
		`$k = Get-ChildItem 'HKCU:\\Software' | Where-Object { (Get-ItemProperty $_.PSPath).ShortcutName -eq 'PrismaLens' } | Select-Object -First 1; (Get-ItemProperty $k.PSPath).InstallLocation`,
	);
	check(
		!!reg && existsSync(join(reg, "PrismaLens.exe")),
		`InstallLocation holds PrismaLens.exe: ${reg}`,
	);
	check(
		stampOf(readFileSync(join(reg, "resources", "app-owner.json"), "utf8")) ===
			"nsis",
		"the installed app is stamped nsis",
	);
	const appVer = powershell(
		`$v = (Get-Item '${join(reg, "PrismaLens.exe")}').VersionInfo; "$($v.ProductMajorPart).$($v.ProductMinorPart).$($v.ProductBuildPart).$($v.ProductPrivatePart)"`,
	);
	check(
		appVer === `${base}.0`,
		`PrismaLens.exe fixed product version is ${base}.0 (${appVer})`,
	);
	const uninstall = uninstallEntries(
		'"$($_.DisplayVersion)|$($_.UninstallString)"',
	).split("|");
	check(
		uninstall[0] === version,
		`Apps & features lists ${version} (${uninstall[0]})`,
	);
	check(existsSync(ownLnk), `the package's shortcut is ${ownLnk}`);
	checkLauncher("after install");
	check(
		!existsSync(join(homedir(), "Desktop", "PrismaLens.lnk")),
		"no Desktop shortcut",
	);

	const lnkTarget = powershell(
		`(New-Object -ComObject WScript.Shell).CreateShortcut('${ownLnk}').TargetPath`,
	);
	const notification = notificationProof({
		check,
		workspace,
		exePath: lnkTarget,
		launcher: ownLnk,
	});
	await rendered(
		(env) => spawn(lnkTarget, [], { env, stdio: "ignore", detached: true }),
		notification,
	);
	notification.verify();
	checkTraySmoke({ check, workspace, exePath: lnkTarget });
	checkLauncher("after first launch");
	await smokeLifecycle(lnkTarget, lifecycleWorkspace);
	checkLauncher("after relaunches");

	// The pinned v26 NSIS template caches every non-web installer, updater config or not.
	const updateConfig = join(reg, "resources", "app-update.yml");
	const cache = join(updaterCache, "installer.exe");
	check(existsSync(cache), `the installer cached itself at ${cache}`);
	const appData = join(process.env.APPDATA, "PrismaLens");
	const sentinel = join(appData, "smoke-sentinel");
	const madeAppData = !existsSync(appData);
	mkdirSync(appData, { recursive: true });
	writeFileSync(sentinel, "kept");
	writeFileSync(join(reg, "user-file.txt"), "mine");
	// A downloaded, not yet installed update: seeded with or without an updater.
	mkdirSync(join(updaterCache, "pending"), { recursive: true });
	writeFileSync(join(updaterCache, "pending", "smoke-pending.exe"), "pending");
	const exe = /^"([^"]+)"/.exec(uninstall[1])?.[1];
	const removed = spawnSync(exe, ["/S", "/currentuser"], { stdio: "inherit" });
	check(removed.status === 0, `silent uninstall exits 0 (${removed.status})`);
	// The silent uninstaller returns at once and finishes in a copy of itself: wait on all it removes.
	const leftovers = () =>
		[join(reg, "PrismaLens.exe"), ownLnk, updaterCache].filter((p) =>
			existsSync(p),
		);
	for (let i = 0; i < 30 && leftovers().length; i++) await wait(1000);
	check(!existsSync(join(reg, "PrismaLens.exe")), "uninstall removed the app");
	check(
		existsSync(join(reg, "user-file.txt")),
		"and kept a file the user put in its folder",
	);
	check(!existsSync(ownLnk), "and its shortcut");
	check(
		!existsSync(updaterCache),
		"and the whole updater cache, the pending download included",
	);
	check(!existsSync(updateConfig), "and the updater configuration");
	check(existsSync(sentinel), `and kept the app's data in ${appData}`);
	rmSync(madeAppData ? appData : sentinel, { recursive: true, force: true });
	rmSync(reg, { recursive: true, force: true });
}

async function mac() {
	const app = "/Applications/PrismaLens.app";
	refuseOver(existsSync(app), app);
	const mount = join(scratch, "mnt");
	mkdirSync(mount);
	run("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-mountpoint",
		mount,
		installer,
	]);
	const src = join(mount, "PrismaLens.app");
	check(
		stampOf(
			readFileSync(
				join(src, "Contents", "Resources", "app-owner.json"),
				"utf8",
			),
		) === "dmg",
		"the dmg's app is stamped dmg",
	);
	cpSync(src, app, { recursive: true, verbatimSymlinks: true });
	run("hdiutil", ["detach", mount]);
	const plist = join(app, "Contents", "Info.plist");
	const key = (k) =>
		run("/usr/libexec/PlistBuddy", ["-c", `Print :${k}`, plist]);
	check(
		key("CFBundleShortVersionString") === base,
		`CFBundleShortVersionString is ${base}`,
	);
	check(key("CFBundleVersion") === base, `CFBundleVersion is ${base}`);
	const verify = spawnSync(
		"codesign",
		["--verify", "--deep", "--strict", app],
		{ encoding: "utf8" },
	);
	check(
		verify.status === 0,
		`codesign --verify --deep --strict passes ${verify.stderr.trim()}`,
	);
	const info = spawnSync("codesign", ["-dv", app], { encoding: "utf8" });
	check(/Signature=adhoc/.test(info.stderr), "the bundle is ad-hoc signed");
	await rendered(() =>
		spawn("open", [
			"-n",
			"-W",
			"--env",
			`PRISMALENS_DESKTOP_SMOKE=${out}`,
			"--env",
			`PRISMALENS_HOME=${workspace}`,
			"--env",
			"PRISMALENS_TELEMETRY=off",
			app,
		]),
	);
	await smokeLifecycle(
		join(app, "Contents/MacOS/PrismaLens"),
		lifecycleWorkspace,
	);
	rmSync(app, { recursive: true, force: true });
	check(!existsSync(app), "the app is removed by deleting the bundle");
}

async function linux() {
	refuseOver(
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a dpkg-query format field
		spawnSync("dpkg-query", ["-W", "-f=${Status}", "prismalens-app"], {
			encoding: "utf8",
		}).stdout?.includes("install ok installed"),
		"prismalens-app",
	);
	const maintainer = run("dpkg-deb", ["-f", installer, "Maintainer"]);
	console.log(`Maintainer: ${maintainer}`);
	check(
		run("dpkg-deb", ["-f", installer, "Package"]) === "prismalens-app",
		"the package is prismalens-app",
	);
	check(
		run("dpkg-deb", ["-f", installer, "Version"]) ===
			version.replace(/-/g, "~"),
		`the package version is ${version.replace(/-/g, "~")}`,
	);
	const stamp = run("sh", [
		"-c",
		`dpkg-deb --fsys-tarfile '${installer}' | tar -xO ./opt/PrismaLens/resources/app-owner.json`,
	]);
	check(stampOf(stamp) === "deb", "the deb's app is stamped deb");
	const cliBefore = spawnSync(
		"sh",
		["-c", 'readlink -f "$(command -v prismalens)"'],
		{ encoding: "utf8" },
	).stdout.trim();
	run("sudo", ["apt-get", "install", "-y", installer], { stdio: "inherit" });
	const cliAfter = spawnSync(
		"sh",
		["-c", 'readlink -f "$(command -v prismalens)"'],
		{ encoding: "utf8" },
	).stdout.trim();
	check(
		cliAfter === cliBefore,
		`prismalens on PATH is unchanged (${cliAfter || "none"})`,
	);
	const alt = spawnSync("update-alternatives", ["--query", "prismalens"], {
		encoding: "utf8",
	});
	check(alt.status !== 0, "no prismalens alternatives entry");
	check(
		existsSync("/usr/share/applications/prismalens.desktop"),
		"the package's menu entry is installed",
	);
	const restricted =
		spawnSync(
			"sysctl",
			["-n", "kernel.apparmor_restrict_unprivileged_userns"],
			{ encoding: "utf8" },
		).stdout.trim() === "1";
	if (restricted)
		check(
			existsSync("/etc/apparmor.d/prismalens-app"),
			"the prismalens-app AppArmor profile is installed",
		);
	const userEntry = join(
		process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
		"applications",
		"prismalens.desktop",
	);
	const hadUserEntry = existsSync(userEntry);
	// Sandboxed: the package's profile is what lets Chromium make its user namespace on Ubuntu 24.04.
	await rendered((env) =>
		spawn("/opt/PrismaLens/prismalens", [], {
			env,
			stdio: "ignore",
			detached: true,
		}),
	);
	await smokeLifecycle("/opt/PrismaLens/prismalens", lifecycleWorkspace);
	check(
		existsSync(userEntry) === hadUserEntry,
		`the app added no ${userEntry}`,
	);
	run("sudo", ["apt-get", "remove", "-y", "prismalens-app"], {
		stdio: "inherit",
	});
	check(
		!existsSync("/opt/PrismaLens/prismalens"),
		"apt remove removed the app",
	);
	check(
		!existsSync("/etc/apparmor.d/prismalens-app"),
		"and its AppArmor profile",
	);
	run("sudo", ["apt-get", "purge", "-y", "prismalens-app"], {
		stdio: "inherit",
	});
}

if (process.platform === "win32") await windows();
else if (process.platform === "darwin") await mac();
else await linux();
check(
	existsSync(join(workspace, "home.json")),
	"uninstall kept the original home",
);
for (const file of ["home.json", "desktop/window-state.json"])
	check(existsSync(join(lifecycleWorkspace, file)), `uninstall kept ${file}`);
if (failed) process.exit(1);
console.log(`native smoke passed: ${basename(installer)}`);
