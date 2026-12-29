// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Loaded with --import before a smoke script: fakes the OS and an existing install, and records
// every copy, removal, listen, package.json write and process call. None of those happens for real.
// The run root's lock addon picks its binary by process.platform, so it loads before that is faked.
import "fs-native-extensions";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const platform = process.env.FAKE_PLATFORM;
const record = process.env.FAKE_RECORD;
const calls = [];
const save = () => fs.writeFileSync(record, JSON.stringify(calls));
const note = (...call) => {
	calls.push(call);
	save();
};
// A change or launch ends the run here, so a script that gets past its guard goes no further.
const stop = () => {
	throw new Error("preload: stopped at the first change");
};

Object.defineProperty(process, "platform", { value: platform });

const {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} = fs;
// An unpacked app, so smoke-desktop gets as far as launching it on a checkout with no release build.
const release = fileURLToPath(new URL("../../release", import.meta.url));
const unpacked = join(release, "win-unpacked");
fs.readdirSync = (path, ...rest) =>
	path === release ? ["win-unpacked"] : readdirSync(path, ...rest);
fs.statSync = (path, ...rest) =>
	path === unpacked ? { isDirectory: () => true } : statSync(path, ...rest);
// smoke-update rewrites the desktop package.json and restores it: drop both writes.
fs.writeFileSync = (path, ...rest) => {
	if (basename(String(path)) === "package.json")
		return note("writeFileSync", String(path));
	return writeFileSync(path, ...rest);
};
net.Server.prototype.listen = () => {
	note("listen");
	stop();
};
fs.existsSync = (path) => {
	if (path === join(unpacked, "PrismaLens.exe")) return true;
	return path === "/Applications/PrismaLens.app"
		? platform === "darwin"
		: existsSync(path);
};
// The mounted dmg's stamp, so an unguarded macOS run reaches its copy.
fs.readFileSync = (path, ...rest) =>
	platform === "darwin" && /[\\/]mnt[\\/].*app-owner\.json$/.test(String(path))
		? '{"kind":"dmg"}'
		: readFileSync(path, ...rest);
fs.cpSync = (from, to) => {
	note("cpSync", from, to);
	stop();
};
// The script's own run root really goes; every other removal is only recorded.
let root;
fs.mkdtempSync = (prefix, ...rest) => {
	const made = mkdtempSync(prefix, ...rest);
	if (prefix === join(process.env.TEMP, "prismalens-test-")) root = made;
	return made;
};
const inRoot = (path) =>
	root !== undefined &&
	(path === root ||
		path.startsWith(root + sep) ||
		path === `${root}.lock` ||
		path === `${root}.new`);
fs.rmSync = (path, ...rest) =>
	inRoot(String(path)) ? rmSync(path, ...rest) : note("rmSync", path);

// With FAKE_NO_UNINSTALL_KEY the account is fresh: listing the Uninstall key without Test-Path
// first fails as PowerShell does, and a script that tests first prints nothing.
const missingUninstallKey = (script) => {
	const tested = script.indexOf("Test-Path");
	if (tested !== -1 && tested < script.indexOf("Get-ChildItem")) return "";
	const stderr =
		"Get-ChildItem : Cannot find path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' because it does not exist.";
	throw Object.assign(new Error(`Command failed: powershell: ${stderr}`), {
		status: 1,
		stderr,
	});
};

childProcess.execFileSync = (cmd, args) => {
	note("execFileSync", cmd, args);
	if (/(^|[\\/])powershell\.exe$/i.test(cmd)) {
		const script = args.at(-1);
		if (!script.includes("CurrentVersion\\Uninstall")) return "0|0|0";
		return process.env.FAKE_NO_UNINSTALL_KEY
			? missingUninstallKey(script)
			: "PrismaLens 0.0.1\r\n";
	}
	if (cmd === "hdiutil" || cmd === "dpkg-deb") return "";
	return stop();
};
childProcess.spawnSync = (cmd, args) => {
	note("spawnSync", cmd, args);
	if (cmd === "dpkg-query")
		return { status: 0, stdout: "install ok installed" };
	return stop();
};
childProcess.spawn = (cmd, args) => {
	note("spawn", cmd, args);
	stop();
};
for (const name of ["exec", "execSync", "execFile", "fork"])
	childProcess[name] = (cmd) => {
		note(name, cmd);
		stop();
	};

save();
syncBuiltinESMExports();
