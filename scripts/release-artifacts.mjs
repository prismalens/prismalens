#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The one list of what a release or nightly attaches (#1239). Builds, checks, notes, the mirror
// and the site's download picker all read it; nothing else names an asset.
//   node scripts/release-artifacts.mjs names <version> <release|nightly> [--emit-only]
//   node scripts/release-artifacts.mjs manifest <version> <release|nightly> <assets-dir> [--out <file>]
//   node scripts/release-artifacts.mjs classify <name>...   prints "<id> <mirror>" per name, or fails
//   node scripts/release-artifacts.mjs desktop <version> <release|nightly> <os>   this OS's desktop names, one per line
import { statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CHANNELS = ["release", "nightly"];
export const MANIFEST = "release-artifacts.json";
export const SUMS = "SHA256SUMS";

/** One line under each unsigned installer's button: how to get past the OS's warning. */
export const UNSIGNED_NOTES = {
	win32:
		"Not code-signed yet. If Windows protects your PC, choose More info → Run anyway.",
	darwin:
		"Not code-signed yet. If macOS blocks it, open System Settings → Privacy & Security and choose Open Anyway.",
};
export const SMART_APP_CONTROL_NOTE =
	"Smart App Control, where it is on, blocks unsigned apps with no override, so the PrismaLens app can't open there until it is signed (#697).";
export const HOMEBREW_NOTE =
	"Installed PrismaLens with Homebrew? Run `brew uninstall --cask prismalens-app` first (your data stays), or keep upgrading with Homebrew.";
export const NIGHTLY_NATIVE_NOTE =
	"A nightly desktop install tells you about newer nightlies once you choose Nightly in Settings → About. To go back to stable, choose Stable there: the app links the newest eligible stable release newer than this nightly.";
export const INSTALL_COMMANDS = {
	unix: "curl -fsSL https://prismalens.io/install.sh | sh",
	win32: "irm https://prismalens.io/install.ps1 | iex",
};

const BOTH = ["release", "nightly"];
const updateMetadata = (os, channel, name) => ({
	id: `update-${os}-${channel}`,
	kind: "update-metadata",
	os,
	arch: os === "darwin" ? "arm64" : "x64",
	name,
	channels: [channel],
	emit: true,
	mirror: false,
	signed: false,
	primary: false,
	consumers: ["desktop updater"],
});
const cli = (target, os, arch) => ({
	id: `cli-${target}`,
	kind: "cli-archive",
	os,
	arch,
	name: (v) =>
		`prismalens-${v}-${target}.${target.startsWith("win32") ? "zip" : "tar.gz"}`,
	channels: BOTH,
	emit: true,
	mirror: "all",
	signed: false,
	primary: false,
	consumers: ["npm launcher", "install scripts", "Homebrew", "Scoop"],
});
// The zips keep their names until install.sh/ps1, the cask and the Scoop manifest move (#1239 (c)).
const zip = (os, arch, name) => ({
	id: `zip-${os}-${arch}`,
	kind: "app-zip",
	os,
	arch,
	name: () => name,
	channels: BOTH,
	emit: true,
	mirror: "all",
	signed: false,
	primary: false,
	consumers: ["install scripts", "prismalens-app cask", "prismalens-app Scoop"],
});

/**
 * Each row: id, kind, os, arch, name(version), channels, emit, mirror (all | newest | false),
 * signed, primary, consumers. `primary` is the operator's call, not derived from `signed`:
 * each native installer leads on its OS while unsigned (#1239, 2026-12-02 ruling).
 */
export const ROWS = [
	cli("darwin-arm64", "darwin", "arm64"),
	cli("darwin-x64", "darwin", "x64"),
	cli("linux-arm64", "linux", "arm64"),
	cli("linux-x64", "linux", "x64"),
	cli("win32-x64", "win32", "x64"),
	zip("win32", "x64", "PrismaLens-Windows-X64-unsigned.zip"),
	zip("darwin", "arm64", "PrismaLens-macOS-ARM64-unsigned.zip"),
	zip("linux", "x64", "PrismaLens-Linux-X64-unsigned.zip"),
	{
		id: "nsis-win-x64",
		kind: "installer",
		format: "exe",
		os: "win32",
		arch: "x64",
		name: (v) => `PrismaLens-Setup-${v}-win-x64-unsigned.exe`,
		channels: BOTH,
		emit: true,
		mirror: "newest",
		signed: false,
		primary: true,
		consumers: ["site", "release notes"],
	},
	{
		id: "dmg-mac-arm64",
		kind: "installer",
		format: "dmg",
		os: "darwin",
		arch: "arm64",
		name: (v) => `PrismaLens-${v}-mac-arm64-unsigned.dmg`,
		channels: BOTH,
		emit: true,
		mirror: "newest",
		signed: false,
		primary: true,
		consumers: ["site", "release notes"],
	},
	{
		id: "deb-linux-amd64",
		kind: "installer",
		format: "deb",
		os: "linux",
		arch: "x64",
		distro: "debian",
		name: (v) => `prismalens-app_${v}_amd64-unsigned.deb`,
		channels: BOTH,
		emit: true,
		mirror: "newest",
		signed: false,
		primary: true,
		consumers: ["site", "release notes"],
	},
	{
		id: "appimage-linux-x64",
		kind: "installer",
		format: "AppImage",
		os: "linux",
		arch: "x64",
		name: () => "PrismaLens-Linux-x64.AppImage",
		channels: BOTH,
		emit: true,
		mirror: "newest",
		signed: false,
		primary: false,
		consumers: ["desktop updater"],
	},
	updateMetadata("win32", "release", () => "latest.yml"),
	updateMetadata("win32", "nightly", () => "nightly.yml"),
	updateMetadata("linux", "release", () => "latest-linux.yml"),
	updateMetadata("linux", "nightly", () => "nightly-linux.yml"),
	updateMetadata("darwin", "release", () => "latest-mac.yml"),
	updateMetadata("darwin", "nightly", () => "nightly-mac.yml"),
	{
		id: "install-sh",
		kind: "script",
		os: null,
		arch: null,
		name: () => "install.sh",
		channels: BOTH,
		emit: true,
		mirror: "all",
		signed: false,
		primary: false,
		consumers: ["prismalens.io/install.sh"],
	},
	{
		id: "install-ps1",
		kind: "script",
		os: null,
		arch: null,
		name: () => "install.ps1",
		channels: BOTH,
		emit: true,
		mirror: "all",
		signed: false,
		primary: false,
		consumers: ["prismalens.io/install.ps1"],
	},
	{
		id: "sbom",
		kind: "sbom",
		os: null,
		arch: null,
		name: (v) => `prismalens-${v}.cdx.json`,
		channels: BOTH,
		emit: true,
		mirror: false,
		signed: false,
		primary: false,
		consumers: ["supply-chain audits"],
	},
	{
		id: "manifest",
		kind: "manifest",
		os: null,
		arch: null,
		name: () => MANIFEST,
		channels: BOTH,
		emit: true,
		mirror: "all",
		signed: false,
		primary: false,
		consumers: ["site download picker"],
	},
];

const assertChannel = (channel) => {
	if (!CHANNELS.includes(channel))
		throw new Error(`channel must be release or nightly, not ${channel}`);
};

/** A row leads its OS's downloads on stable releases only; nightly natives are never linked. */
export const isPrimary = (row, channel) =>
	channel === "release" && row.primary === true;

/** Every emitted row this channel attaches, the index aside. */
export function payload(version, channel) {
	assertChannel(channel);
	return ROWS.filter((r) => r.emit && r.channels.includes(channel)).map(
		(r) => ({ row: r, name: r.name(version) }),
	);
}

export const payloadNames = (version, channel) =>
	payload(version, channel).map((p) => p.name);

/** Payload plus SHA256SUMS: exactly what the release carries. */
export const attachedNames = (version, channel) => [
	...payloadNames(version, channel),
	SUMS,
];

/** The CLI digest projection the npm launcher pins: the five archives. */
export const cliNames = (version) =>
	ROWS.filter((r) => r.kind === "cli-archive").map((r) => r.name(version));

/** The desktop artifacts one OS's build job produces for a channel. */
export const desktopNames = (version, channel, os) =>
	payload(version, channel)
		.filter(
			(p) =>
				p.row.os === os &&
				(p.row.kind === "app-zip" ||
					p.row.kind === "installer" ||
					p.row.kind === "update-metadata"),
		)
		.map((p) => p.name);

const VERSION = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The row a file name belongs to, historical rows included, so any tag classifies; null if none.
 * The version is matched, not given, so the mirror can classify a tag from its SHA256SUMS alone.
 */
export function classify(name) {
	for (const row of ROWS) {
		const pattern = escapeRegExp(row.name("\0")).replace("\0", `(${VERSION})`);
		const m = new RegExp(`^${pattern}$`).exec(name);
		if (m) return { row, version: m[1] ?? null };
	}
	return null;
}

/** The manifest's JSON for the payload files in `dir`, sizes read from disk. */
export function buildManifest(version, channel, sizeOf) {
	const artifacts = payload(version, channel)
		.filter((p) => p.row.id !== "manifest")
		.map(({ row, name }) => ({
			name,
			os: row.os,
			arch: row.arch,
			kind: row.kind,
			...(row.format ? { format: row.format } : {}),
			...(row.distro ? { distro: row.distro } : {}),
			signed: row.signed,
			primary: isPrimary(row, channel),
			size: sizeOf(name),
			...(row.kind === "installer" && !row.signed && UNSIGNED_NOTES[row.os]
				? { note: UNSIGNED_NOTES[row.os] }
				: {}),
		}));
	return {
		schema: 1,
		version,
		channel,
		installCommands: INSTALL_COMMANDS,
		artifacts,
	};
}

export function writeManifest(
	version,
	channel,
	dir,
	out = join(dir, MANIFEST),
) {
	const manifest = buildManifest(version, channel, (name) => {
		const size = statSync(join(dir, name), { throwIfNoEntry: false })?.size;
		if (size === undefined) throw new Error(`${name} is not in ${dir}`);
		return size;
	});
	writeFileSync(out, `${JSON.stringify(manifest, null, "\t")}\n`);
	return manifest;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	const [cmd, ...args] = process.argv.slice(2);
	const usage = () => {
		console.error(
			"usage: release-artifacts.mjs names <version> <channel> | attached <version> <channel> | manifest <version> <channel> <dir> [--out <file>] | classify <name>... | desktop <version> <channel> <os>",
		);
		process.exit(2);
	};
	if (cmd === "names" && args.length >= 2)
		console.log(payloadNames(args[0], args[1]).join("\n"));
	else if (cmd === "attached" && args.length >= 2)
		console.log(attachedNames(args[0], args[1]).join("\n"));
	else if (cmd === "desktop" && args.length === 3)
		console.log(desktopNames(args[0], args[1], args[2]).join("\n"));
	else if (cmd === "manifest" && args.length >= 3) {
		const out = args.includes("--out")
			? args[args.indexOf("--out") + 1]
			: undefined;
		const dir = args[2];
		const m = writeManifest(args[0], args[1], dir, out);
		console.log(`${MANIFEST}: ${m.artifacts.length} artifacts`);
	} else if (cmd === "classify" && args.length) {
		let bad = false;
		for (const name of args) {
			const c = classify(name);
			if (!c) {
				console.error(
					`::error::${name} is no row of scripts/release-artifacts.mjs`,
				);
				bad = true;
			} else console.log(`${c.row.id} ${c.row.mirror}`);
		}
		if (bad) process.exit(1);
	} else usage();
}
