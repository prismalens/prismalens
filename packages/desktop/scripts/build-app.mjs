#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * The packaged app in two electron-builder runs per OS (#1239 (a)): `dir` builds the unpacked app
 * stamped `zip`; `native` builds this OS's installer stamped with its kind and copies it out under
 * its name in scripts/release-artifacts.mjs. Both read the version from package.json, so a nightly
 * stamps it there first.
 *   node scripts/build-app.mjs dir
 *   node scripts/build-app.mjs zip --out <file>
 *   node scripts/build-app.mjs native --channel <release|nightly> --out <dir>
 */

import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadUpdateSigningKeys } from "builder-util";
import { payload } from "../../../scripts/release-artifacts.mjs";
import { signFeed, trustKeys } from "./update-signing.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const release = join(root, "release");
const build = join(root, "build");

// TODO(operator): a role address at prismalens.io for the .deb's Maintainer (#1239 open question 1);
// `dpkg -s` publishes it for good. Until it is set, the build uses BUILD_FALLBACK_MAINTAINER.
export const DEB_MAINTAINER = "";
export const BUILD_FALLBACK_MAINTAINER = "PrismaLens <noreply@github.com>";
export const debMaintainer = () => DEB_MAINTAINER || BUILD_FALLBACK_MAINTAINER;

/** The stamp kinds, one per packaged artifact; launcher.ts's readAppStamp reads them back. */
export const NATIVE = {
	win32: { kind: "nsis", target: ["--win", "nsis"], ext: ".exe" },
	darwin: { kind: "dmg", target: ["--mac", "dmg"], ext: ".dmg" },
	linux: { kind: "deb", target: ["--linux", "deb"], ext: ".deb" },
};

export function writeStamp(kind, dir = build) {
	writeFileSync(join(dir, "app-owner.json"), JSON.stringify({ kind }));
}

/** The version keys each OS's packaging reads; CH1 (d) and #1239 (a) pin them. */
export function versionArgs(version, platform) {
	const base = version.split("-")[0];
	if (platform === "darwin")
		return [
			`-c.mac.bundleShortVersion=${base}`,
			`-c.mac.bundleVersion=${base}`,
		];
	if (platform === "win32") return [`-c.buildVersion=${version}`];
	return [];
}

/** electron-builder appends a CI build number to buildVersion when one of these is set. */
const BUILD_NUMBER_ENVS = [
	"BUILD_NUMBER",
	"TRAVIS_BUILD_NUMBER",
	"APPVEYOR_BUILD_NUMBER",
	"CIRCLE_BUILD_NUM",
	"BUILD_BUILDNUMBER",
	"CI_PIPELINE_IID",
];

/** The environment electron-builder runs in, whatever environment started this script. */
export function builderEnv(callerEnv = process.env) {
	const env = { ...callerEnv };
	for (const k of BUILD_NUMBER_ENVS) delete env[k];
	// electron-builder guesses the package manager from the caller's env; run as plain `node`
	// it picks npm, whose module collector dies silently in this pnpm workspace (#1239).
	const pm = JSON.parse(
		readFileSync(join(root, "../../package.json"), "utf8"),
	).packageManager;
	env.npm_config_user_agent = `${pm.replace("@", "/")} node/${process.version}`;
	return env;
}

function electronBuilder(args, keys = []) {
	const entry = createRequire(join(root, "package.json")).resolve(
		"electron-builder",
	);
	const cli = resolve(dirname(entry), "../cli.js");
	const env = builderEnv();
	delete env.ELECTRON_BUILDER_UPDATE_SIGN_KEY;
	delete env.ELECTRON_BUILDER_UPDATE_SIGN_KEY_FILE;
	if (keys.length) {
		env.PRISMALENS_UPDATE_PUBLIC_KEYS = JSON.stringify(trustKeys(keys));
		args.push("-c.beforePack=./scripts/update-signing.mjs");
	}
	execFileSync(process.execPath, [cli, ...args, "--publish", "never"], {
		cwd: root,
		env,
		stdio: "inherit",
	});
}

const version = () =>
	JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

/** The unpacked app folder the `dir` run left: electron-builder also leaves .icon-* caches here (#745). */
export function unpackedDir() {
	const dirs = readdirSync(release, { withFileTypes: true }).filter(
		(d) => d.isDirectory() && !d.name.startsWith("."),
	);
	if (dirs.length !== 1)
		throw new Error(
			`expected one unpacked app in ${release}, found ${dirs.map((d) => d.name).join(", ") || "none"}`,
		);
	return join(release, dirs[0].name);
}

function walk(dir, files = [], dirs = []) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) {
			dirs.push(p);
			walk(p, files, dirs);
		} else files.push(p);
	}
	return { files, dirs };
}

/**
 * The uninstaller's file list: each shipped file, then each shipped folder deepest first, removed
 * only when empty, so a file the user added survives (installer.nsh's customRemoveFiles).
 */
export function installedFilesNsh(appDir) {
	const { files, dirs } = walk(appDir);
	const rel = (p) => relative(appDir, p).split(sep).join("\\");
	const quote = (s) => s.replace(/\$/g, "$$$$").replace(/"/g, '$\\"');
	const depth = (p) => rel(p).split("\\").length;
	return [
		...files.map((f) => `Delete "$INSTDIR\\${quote(rel(f))}"`),
		// biome-ignore lint/suspicious/noTemplateCurlyInString: an NSIS define, not a JS placeholder
		'Delete "$INSTDIR\\${UNINSTALL_FILENAME}"',
		'Delete "$INSTDIR\\uninstallerIcon.ico"',
		...dirs
			.sort((a, b) => depth(b) - depth(a))
			.map((d) => `RMDir "$INSTDIR\\${quote(rel(d))}"`),
		'RMDir "$INSTDIR"',
		"",
	].join("\r\n");
}

function zip(out) {
	const dir = unpackedDir();
	rmSync(out, { force: true });
	mkdirSync(dirname(out), { recursive: true });
	const cwd = dirname(dir);
	const name = relative(cwd, dir);
	if (process.platform === "darwin")
		// ditto keeps the .app bundle's symlinks, modes and signature.
		execFileSync("ditto", ["-c", "-k", "--keepParent", dir, out]);
	else if (process.platform === "win32") {
		try {
			execFileSync("7z", ["a", "-tzip", out, name], { cwd, stdio: "ignore" });
		} catch {
			// Windows's own bsdtar: a GNU tar on PATH reads "E:\..." as a remote host.
			const tar = join(
				process.env.SystemRoot ?? "C:\\Windows",
				"System32",
				"tar.exe",
			);
			execFileSync(tar, ["-a", "-c", "-f", out, name], { cwd });
		}
	} else execFileSync("zip", ["-qry", out, name], { cwd });
	const size = statSync(out).size;
	if (size < 50_000_000)
		throw new Error(`${out} is ${size} bytes; ${dir} is not the app`);
}

/**
 * electron-builder's arguments for one OS's native installer. It writes the matrix name
 * itself: the .deb default is built from the scoped package name, and its "/" is a folder (#1239).
 */
export function nativeArgs(os, v, channel) {
	const spec = NATIVE[os];
	if (!spec) throw new Error(`no native installer on ${os}`);
	return installerArgs(spec, os, v, channel);
}

function installerArgs(spec, os, v, channel) {
	const row = payload(v, channel).find(
		(p) =>
			p.row.kind === "installer" &&
			p.row.os === os &&
			`.${p.row.format}` === spec.ext,
	);
	if (!row) throw new Error(`no ${os} installer row for ${channel} ${v}`);
	const args = [
		...spec.target,
		...versionArgs(v, os),
		`-c.${spec.kind === "appimage" ? "appImage" : spec.kind}.artifactName=${row.name}`,
	];
	if (spec.kind === "deb") args.push(`-c.linux.maintainer=${debMaintainer()}`);
	return { spec, name: row.name, args };
}

function native(channel, out, appImage = false) {
	const os = process.platform;
	const { spec, name, args } = appImage
		? installerArgs(
				{ kind: "appimage", target: ["--linux", "AppImage"], ext: ".AppImage" },
				os,
				version(),
				channel,
			)
		: nativeArgs(os, version(), channel);
	if (spec.kind === "nsis")
		writeFileSync(
			join(build, "installed-files.nsh"),
			installedFilesNsh(unpackedDir()),
		);
	if (spec.kind === "deb" && !DEB_MAINTAINER)
		console.warn(
			`::warning::the .deb's Maintainer is the build fallback "${BUILD_FALLBACK_MAINTAINER}"; set DEB_MAINTAINER in packages/desktop/scripts/build-app.mjs`,
		);
	writeStamp(spec.kind);
	const installers = () =>
		readdirSync(release).filter((f) => f.endsWith(spec.ext));
	for (const f of installers()) rmSync(join(release, f));
	const keys = spec.kind === "deb" ? [] : loadUpdateSigningKeys();
	const updateTarget = keys.length > 0;
	const feed = process.env.PRISMALENS_DESKTOP_BUILD_UPDATE_FEED;
	const channelName = channel === "nightly" ? "nightly" : "latest";
	const metadata = `${channelName}${appImage ? "-linux" : spec.kind === "dmg" ? "-mac" : ""}.yml`;
	if (updateTarget) {
		args.push(
			"-c.generateUpdatesFilesForAllChannels=false",
			`-c.publish.channel=${channelName}`,
		);
		if (feed)
			args.push("-c.publish.provider=generic", `-c.publish.url=${feed}`);
		else
			args.push(
				"-c.publish.provider=github",
				"-c.publish.owner=prismalens",
				"-c.publish.repo=prismalens",
			);
		if (spec.kind === "nsis")
			args.push("-c.win.verifyUpdateCodeSignature=false");
		rmSync(join(release, metadata), { force: true });
	}
	electronBuilder(args, keys);
	const made = installers();
	if (made.length !== 1 || made[0] !== name)
		throw new Error(
			`expected ${name} in ${release}, found ${made.join(", ") || "none"}`,
		);
	mkdirSync(out, { recursive: true });
	copyFileSync(join(release, name), join(out, name));
	if (updateTarget) {
		const file = join(release, metadata);
		writeFileSync(file, signFeed(readFileSync(file, "utf8"), keys));
		copyFileSync(file, join(out, metadata));
	}
	console.log(`${name} (${statSync(join(out, name)).size} bytes)`);
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: { out: { type: "string" }, channel: { type: "string" } },
	});
	const [cmd] = positionals;
	if (cmd === "dir") {
		writeStamp("zip");
		rmSync(release, { recursive: true, force: true });
		electronBuilder(["--dir", ...versionArgs(version(), process.platform)]);
	} else if (cmd === "zip" && values.out) zip(resolve(values.out));
	else if ((cmd === "native" || cmd === "appimage") && values.out)
		native(
			values.channel ?? "release",
			resolve(values.out),
			cmd === "appimage",
		);
	else {
		console.error(
			"usage: build-app.mjs dir | zip --out <file> | native|appimage --channel <release|nightly> --out <dir>",
		);
		process.exit(2);
	}
}
