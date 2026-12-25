// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// The one list of what a release or nightly attaches (#1239 (a)): its payload and attached sets, which
// installer leads where, the names old and new tags classify by, and the manifest the site reads.
import "./lib/test-temp.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	scoopAppManifest,
	WINDOWS_APP_ZIP,
} from "./install/package-manifests.mjs";
import {
	attachedNames,
	buildManifest,
	CHANNELS,
	classify,
	cliNames,
	desktopNames,
	HOMEBREW_NOTE,
	INSTALL_COMMANDS,
	isPrimary,
	MANIFEST,
	NIGHTLY_NATIVE_NOTE,
	payload,
	payloadNames,
	ROWS,
	SMART_APP_CONTROL_NOTE,
	SUMS,
	UNSIGNED_NOTES,
	writeManifest,
} from "./release-artifacts.mjs";

const SCRIPT = fileURLToPath(
	new URL("./release-artifacts.mjs", import.meta.url),
);
const V = "0.5.8";
const NV = "0.5.8-nightly.20261202";

const RELEASE = [
	"prismalens-0.5.8-darwin-arm64.tar.gz",
	"prismalens-0.5.8-darwin-x64.tar.gz",
	"prismalens-0.5.8-linux-arm64.tar.gz",
	"prismalens-0.5.8-linux-x64.tar.gz",
	"prismalens-0.5.8-win32-x64.zip",
	"PrismaLens-Windows-X64-unsigned.zip",
	"PrismaLens-macOS-ARM64-unsigned.zip",
	"PrismaLens-Linux-X64-unsigned.zip",
	"PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
	"PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
	"prismalens-app_0.5.8_amd64-unsigned.deb",
	"PrismaLens-Linux-x64.AppImage",
	"latest.yml",
	"latest-linux.yml",
	"latest-mac.yml",
	"install.sh",
	"install.ps1",
	"prismalens-0.5.8.cdx.json",
	"release-artifacts.json",
];
const NIGHTLY = [
	"prismalens-0.5.8-nightly.20261202-darwin-arm64.tar.gz",
	"prismalens-0.5.8-nightly.20261202-darwin-x64.tar.gz",
	"prismalens-0.5.8-nightly.20261202-linux-arm64.tar.gz",
	"prismalens-0.5.8-nightly.20261202-linux-x64.tar.gz",
	"prismalens-0.5.8-nightly.20261202-win32-x64.zip",
	"PrismaLens-Windows-X64-unsigned.zip",
	"PrismaLens-macOS-ARM64-unsigned.zip",
	"PrismaLens-Linux-X64-unsigned.zip",
	"PrismaLens-Setup-0.5.8-nightly.20261202-win-x64-unsigned.exe",
	"PrismaLens-0.5.8-nightly.20261202-mac-arm64-unsigned.dmg",
	"prismalens-app_0.5.8-nightly.20261202_amd64-unsigned.deb",
	"PrismaLens-Linux-x64.AppImage",
	"nightly.yml",
	"nightly-linux.yml",
	"nightly-mac.yml",
	"install.sh",
	"install.ps1",
	"prismalens-0.5.8-nightly.20261202.cdx.json",
	"release-artifacts.json",
];

test("stable and nightly publish 19 assets each, with SHA256SUMS attached last", () => {
	assert.deepEqual(
		[
			payloadNames(V, "release"),
			payloadNames(NV, "nightly"),
			attachedNames(V, "release"),
			attachedNames(NV, "nightly"),
		],
		[RELEASE, NIGHTLY, [...RELEASE, "SHA256SUMS"], [...NIGHTLY, "SHA256SUMS"]],
	);
	assert.deepEqual([RELEASE.length, NIGHTLY.length], [19, 19]);
});

test("payload pairs each name with its row, and refuses a channel that is neither release nor nightly", () => {
	assert.deepEqual(
		payload(V, "release").map((p) => [p.row.id, p.name]),
		[
			["cli-darwin-arm64", RELEASE[0]],
			["cli-darwin-x64", RELEASE[1]],
			["cli-linux-arm64", RELEASE[2]],
			["cli-linux-x64", RELEASE[3]],
			["cli-win32-x64", RELEASE[4]],
			["zip-win32-x64", RELEASE[5]],
			["zip-darwin-arm64", RELEASE[6]],
			["zip-linux-x64", RELEASE[7]],
			["nsis-win-x64", RELEASE[8]],
			["dmg-mac-arm64", RELEASE[9]],
			["deb-linux-amd64", RELEASE[10]],
			["appimage-linux-x64", RELEASE[11]],
			["update-win32-release", RELEASE[12]],
			["update-linux-release", RELEASE[13]],
			["update-darwin-release", RELEASE[14]],
			["install-sh", "install.sh"],
			["install-ps1", "install.ps1"],
			["sbom", RELEASE[17]],
			["manifest", "release-artifacts.json"],
		],
	);
	assert.deepEqual(CHANNELS, ["release", "nightly"]);
	assert.throws(
		() => payload(V, "beta"),
		new Error("channel must be release or nightly, not beta"),
	);
});

test("the SHA256SUMS name and the manifest name are the published ones", () => {
	assert.deepEqual([SUMS, MANIFEST], ["SHA256SUMS", "release-artifacts.json"]);
});

test("on a release each OS's native installer is primary (nsis on win32, dmg on darwin arm64, deb on linux x64) and nothing else is", () => {
	const primary = payload(V, "release")
		.filter((p) => isPrimary(p.row, "release"))
		.map((p) => [p.row.id, p.row.os, p.row.arch]);
	assert.deepEqual(primary, [
		["nsis-win-x64", "win32", "x64"],
		["dmg-mac-arm64", "darwin", "arm64"],
		["deb-linux-amd64", "linux", "x64"],
	]);
});

test("on a nightly no row is primary, so no nightly installer is ever linked as the main download", () => {
	assert.deepEqual(
		payload(NV, "nightly").filter((p) => isPrimary(p.row, "nightly")),
		[],
	);
});

test("primary is not computed from signed: the three installers are unsigned and primary on a release, every row is unsigned", () => {
	assert.deepEqual(
		[
			ROWS.every((r) => r.signed === false),
			ROWS.filter((r) => r.primary).map((r) => r.id),
		],
		[true, ["nsis-win-x64", "dmg-mac-arm64", "deb-linux-amd64"]],
	);
});

test("the matrix carries id, kind, os, arch, name, channels, emit, mirror, signed, primary and consumers on every row", () => {
	assert.deepEqual(
		ROWS.map((r) => [
			r.id,
			r.kind,
			r.os,
			r.arch,
			r.channels,
			r.emit,
			r.mirror,
			Array.isArray(r.consumers) && r.consumers.length > 0,
			typeof r.name,
		]),
		[
			[
				"cli-darwin-arm64",
				"cli-archive",
				"darwin",
				"arm64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"cli-darwin-x64",
				"cli-archive",
				"darwin",
				"x64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"cli-linux-arm64",
				"cli-archive",
				"linux",
				"arm64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"cli-linux-x64",
				"cli-archive",
				"linux",
				"x64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"cli-win32-x64",
				"cli-archive",
				"win32",
				"x64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"zip-win32-x64",
				"app-zip",
				"win32",
				"x64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"zip-darwin-arm64",
				"app-zip",
				"darwin",
				"arm64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"zip-linux-x64",
				"app-zip",
				"linux",
				"x64",
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"nsis-win-x64",
				"installer",
				"win32",
				"x64",
				["release", "nightly"],
				true,
				"newest",
				true,
				"function",
			],
			[
				"dmg-mac-arm64",
				"installer",
				"darwin",
				"arm64",
				["release", "nightly"],
				true,
				"newest",
				true,
				"function",
			],
			[
				"deb-linux-amd64",
				"installer",
				"linux",
				"x64",
				["release", "nightly"],
				true,
				"newest",
				true,
				"function",
			],
			[
				"appimage-linux-x64",
				"installer",
				"linux",
				"x64",
				["release", "nightly"],
				true,
				"newest",
				true,
				"function",
			],
			[
				"update-win32-release",
				"update-metadata",
				"win32",
				"x64",
				["release"],
				true,
				false,
				true,
				"function",
			],
			[
				"update-win32-nightly",
				"update-metadata",
				"win32",
				"x64",
				["nightly"],
				true,
				false,
				true,
				"function",
			],
			[
				"update-linux-release",
				"update-metadata",
				"linux",
				"x64",
				["release"],
				true,
				false,
				true,
				"function",
			],
			[
				"update-linux-nightly",
				"update-metadata",
				"linux",
				"x64",
				["nightly"],
				true,
				false,
				true,
				"function",
			],
			[
				"update-darwin-release",
				"update-metadata",
				"darwin",
				"arm64",
				["release"],
				true,
				false,
				true,
				"function",
			],
			[
				"update-darwin-nightly",
				"update-metadata",
				"darwin",
				"arm64",
				["nightly"],
				true,
				false,
				true,
				"function",
			],
			[
				"install-sh",
				"script",
				null,
				null,
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"install-ps1",
				"script",
				null,
				null,
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
			[
				"sbom",
				"sbom",
				null,
				null,
				["release", "nightly"],
				true,
				false,
				true,
				"function",
			],
			[
				"manifest",
				"manifest",
				null,
				null,
				["release", "nightly"],
				true,
				"all",
				true,
				"function",
			],
		],
	);
});

test("the CLI projection is the five archives, nightly included, and nothing else", () => {
	assert.deepEqual(cliNames(V), RELEASE.slice(0, 5));
	assert.deepEqual(cliNames(NV), NIGHTLY.slice(0, 5));
});

test("each OS publishes its desktop archives, installers and updater manifests for the selected channel", () => {
	assert.deepEqual(
		[
			desktopNames(V, "release", "win32"),
			desktopNames(V, "release", "darwin"),
			desktopNames(V, "release", "linux"),
			desktopNames(NV, "nightly", "win32"),
			desktopNames(NV, "nightly", "darwin"),
			desktopNames(NV, "nightly", "linux"),
			desktopNames(V, "release", "freebsd"),
		],
		[
			[
				"PrismaLens-Windows-X64-unsigned.zip",
				"PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
				"latest.yml",
			],
			[
				"PrismaLens-macOS-ARM64-unsigned.zip",
				"PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
				"latest-mac.yml",
			],
			[
				"PrismaLens-Linux-X64-unsigned.zip",
				"prismalens-app_0.5.8_amd64-unsigned.deb",
				"PrismaLens-Linux-x64.AppImage",
				"latest-linux.yml",
			],
			[
				"PrismaLens-Windows-X64-unsigned.zip",
				"PrismaLens-Setup-0.5.8-nightly.20261202-win-x64-unsigned.exe",
				"nightly.yml",
			],
			[
				"PrismaLens-macOS-ARM64-unsigned.zip",
				"PrismaLens-0.5.8-nightly.20261202-mac-arm64-unsigned.dmg",
				"nightly-mac.yml",
			],
			[
				"PrismaLens-Linux-X64-unsigned.zip",
				"prismalens-app_0.5.8-nightly.20261202_amd64-unsigned.deb",
				"PrismaLens-Linux-x64.AppImage",
				"nightly-linux.yml",
			],
			[],
		],
	);
});

test("every payload name of both channels classifies to its own row with its own version", () => {
	const seen = [
		...payload(V, "release").map((p) => [p, V]),
		...payload(NV, "nightly").map((p) => [p, NV]),
	].map(([p]) => {
		const c = classify(p.name);
		return [p.name, c?.row.id, c?.version];
	});
	const expected = [
		...payload(V, "release").map((p) => [
			p.name,
			p.row.id,
			p.row.name(V) === p.row.name("x") ? null : V,
		]),
		...payload(NV, "nightly").map((p) => [
			p.name,
			p.row.id,
			p.row.name(NV) === p.row.name("x") ? null : NV,
		]),
	];
	assert.deepEqual(seen, expected);
});

test("a name no row produces classifies as null: a foreign archive, an old-style name, SHA256SUMS and a stray file", () => {
	assert.deepEqual(
		[
			"prismalens-0.5.8-freebsd-x64.tar.gz",
			"PrismaLens-Setup-0.5.8-win-arm64-unsigned.exe",
			"prismalens-app_0.5.8_arm64-unsigned.deb",
			"PrismaLens-Windows-X64.zip",
			"SHA256SUMS",
			"stray.bin",
			"xinstall.sh",
			"prismalens-0.5.8-win32-x64.zip.sig",
		].map((n) => classify(n)),
		Array(8).fill(null),
	);
});

test("a retired row stays in the matrix so old tags classify: flipping a zip to emit false drops it from the payload, not from classify", () => {
	const zip = ROWS.find((r) => r.id === "zip-win32-x64");
	const before = payloadNames(V, "release").length;
	zip.emit = false;
	try {
		assert.deepEqual(
			[
				before,
				payloadNames(V, "release").length,
				payloadNames(V, "release").includes(
					"PrismaLens-Windows-X64-unsigned.zip",
				),
				classify("PrismaLens-Windows-X64-unsigned.zip")?.row.id,
			],
			[19, 18, false, "zip-win32-x64"],
		);
	} finally {
		zip.emit = true;
	}
});

test("the three app zips keep their historical names as literals, whatever the matrix says", () => {
	assert.deepEqual(
		ROWS.filter((r) => r.kind === "app-zip").map((r) => r.name("9.9.9")),
		[
			"PrismaLens-Windows-X64-unsigned.zip",
			"PrismaLens-macOS-ARM64-unsigned.zip",
			"PrismaLens-Linux-X64-unsigned.zip",
		],
	);
});

const sizeOf = (name) => name.length;

test("a release's manifest lists the 18 payload files beside itself and includes installer metadata", () => {
	const m = buildManifest(V, "release", sizeOf);
	assert.deepEqual(
		[m.schema, m.version, m.channel, m.installCommands, m.artifacts.length],
		[1, V, "release", INSTALL_COMMANDS, 18],
	);
	const byName = Object.fromEntries(m.artifacts.map((a) => [a.name, a]));
	assert.deepEqual(byName["PrismaLens-Setup-0.5.8-win-x64-unsigned.exe"], {
		name: "PrismaLens-Setup-0.5.8-win-x64-unsigned.exe",
		os: "win32",
		arch: "x64",
		kind: "installer",
		format: "exe",
		signed: false,
		primary: true,
		size: "PrismaLens-Setup-0.5.8-win-x64-unsigned.exe".length,
		note: UNSIGNED_NOTES.win32,
	});
	assert.deepEqual(byName["PrismaLens-0.5.8-mac-arm64-unsigned.dmg"], {
		name: "PrismaLens-0.5.8-mac-arm64-unsigned.dmg",
		os: "darwin",
		arch: "arm64",
		kind: "installer",
		format: "dmg",
		signed: false,
		primary: true,
		size: "PrismaLens-0.5.8-mac-arm64-unsigned.dmg".length,
		note: UNSIGNED_NOTES.darwin,
	});
	assert.deepEqual(byName["prismalens-app_0.5.8_amd64-unsigned.deb"], {
		name: "prismalens-app_0.5.8_amd64-unsigned.deb",
		os: "linux",
		arch: "x64",
		kind: "installer",
		format: "deb",
		distro: "debian",
		signed: false,
		primary: true,
		size: "prismalens-app_0.5.8_amd64-unsigned.deb".length,
	});
	assert.deepEqual(byName["prismalens-0.5.8-linux-x64.tar.gz"], {
		name: "prismalens-0.5.8-linux-x64.tar.gz",
		os: "linux",
		arch: "x64",
		kind: "cli-archive",
		signed: false,
		primary: false,
		size: "prismalens-0.5.8-linux-x64.tar.gz".length,
	});
	assert.deepEqual(byName["install.sh"], {
		name: "install.sh",
		os: null,
		arch: null,
		kind: "script",
		signed: false,
		primary: false,
		size: "install.sh".length,
	});
	assert.equal("release-artifacts.json" in byName, false);
});

test("a nightly's manifest lists 18 files, none primary, with the installers' notes kept", () => {
	const m = buildManifest(NV, "nightly", sizeOf);
	assert.deepEqual(
		[
			m.channel,
			m.artifacts.length,
			m.artifacts.filter((a) => a.primary),
			m.artifacts.filter((a) => a.kind === "app-zip").map((a) => a.name),
			m.artifacts.filter((a) => a.note).map((a) => a.note),
		],
		[
			"nightly",
			18,
			[],
			[
				"PrismaLens-Windows-X64-unsigned.zip",
				"PrismaLens-macOS-ARM64-unsigned.zip",
				"PrismaLens-Linux-X64-unsigned.zip",
			],
			[UNSIGNED_NOTES.win32, UNSIGNED_NOTES.darwin],
		],
	);
});

test("writeManifest writes tab-indented JSON with a final newline, sizes read from the files, and refuses a payload file that is missing", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-art-"));
	try {
		// A different length per file, none its name's, so a swapped or derived size shows.
		const files = payloadNames(V, "release")
			.filter((name) => name !== MANIFEST)
			.map((name, i) => [name, 100 + i]);
		for (const [name, size] of files)
			writeFileSync(join(dir, name), "x".repeat(size));
		const m = writeManifest(V, "release", dir);
		const text = readFileSync(join(dir, MANIFEST), "utf8");
		assert.deepEqual(
			[text, m.artifacts.map((a) => [a.name, a.size])],
			[`${JSON.stringify(m, null, "\t")}\n`, files],
		);
		rmSync(join(dir, "install.ps1"));
		assert.throws(
			() => writeManifest(V, "release", dir, join(dir, "other.json")),
			new Error(`install.ps1 is not in ${dir}`),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the unsigned labels are one-line notes that start with 'Not code-signed yet' for Windows and macOS, and Linux has none", () => {
	assert.deepEqual(
		[
			Object.keys(UNSIGNED_NOTES),
			Object.values(UNSIGNED_NOTES).every(
				(n) =>
					!n.includes("\n") &&
					n.length <= 140 &&
					n.startsWith("Not code-signed yet."),
			),
		],
		[["win32", "darwin"], true],
	);
});

test("the Smart App Control, Homebrew and nightly notes and the install commands are the published wording", () => {
	assert.deepEqual(
		[
			SMART_APP_CONTROL_NOTE,
			HOMEBREW_NOTE,
			NIGHTLY_NATIVE_NOTE,
			INSTALL_COMMANDS,
		],
		[
			"Smart App Control, where it is on, blocks unsigned apps with no override, so the PrismaLens app can't open there until it is signed (#697).",
			"Installed PrismaLens with Homebrew? Run `brew uninstall --cask prismalens-app` first (your data stays), or keep upgrading with Homebrew.",
			"A nightly desktop install tells you about newer nightlies once you choose Nightly in Settings → About. To go back to stable, choose Stable there: the app links the newest eligible stable release newer than this nightly.",
			{
				unix: "curl -fsSL https://prismalens.io/install.sh | sh",
				win32: "irm https://prismalens.io/install.ps1 | iex",
			},
		],
	);
});

const root = new URL("../", import.meta.url);

test("install.ps1 and the Scoop manifest's notes carry the Smart App Control note verbatim", () => {
	const ps1 = readFileSync(
		new URL("scripts/install/install.ps1", root),
		"utf8",
	);
	const scoop = JSON.parse(
		scoopAppManifest({
			version: V,
			baseUrl: "https://example.test",
			sums: new Map([[WINDOWS_APP_ZIP, "a".repeat(64)]]),
		}),
	);
	assert.deepEqual(
		[
			ps1.includes(SMART_APP_CONTROL_NOTE),
			scoop.notes.includes(SMART_APP_CONTROL_NOTE),
		],
		[true, true],
	);
});

const cli = (...args) =>
	spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

test("the CLI's names, attached and desktop commands print one name per line", () => {
	const names = cli("names", V, "release");
	const attached = cli("attached", NV, "nightly");
	const desktop = cli("desktop", V, "release", "linux");
	assert.deepEqual(
		[
			[names.status, names.stdout],
			[attached.status, attached.stdout],
			[desktop.status, desktop.stdout],
		],
		[
			[0, `${RELEASE.join("\n")}\n`],
			[0, `${[...NIGHTLY, "SHA256SUMS"].join("\n")}\n`],
			[
				0,
				"PrismaLens-Linux-X64-unsigned.zip\nprismalens-app_0.5.8_amd64-unsigned.deb\nPrismaLens-Linux-x64.AppImage\nlatest-linux.yml\n",
			],
		],
	);
});

test("the CLI's classify prints each name's row id and mirror rule, and exits 1 with an ::error:: naming the name that is no row", () => {
	const ok = cli("classify", RELEASE[8], "install.sh", RELEASE[17]);
	const bad = cli("classify", "install.sh", "stray.bin");
	assert.deepEqual(
		[ok.status, ok.stdout, bad.status, bad.stdout, bad.stderr],
		[
			0,
			"nsis-win-x64 newest\ninstall-sh all\nsbom false\n",
			1,
			"install-sh all\n",
			"::error::stray.bin is no row of scripts/release-artifacts.mjs\n",
		],
	);
});

test("the CLI's manifest command writes the manifest into the folder, or to --out, and prints the artifact count", () => {
	const dir = mkdtempSync(join(tmpdir(), "pl-art-"));
	try {
		for (const name of payloadNames(NV, "nightly"))
			if (name !== MANIFEST) writeFileSync(join(dir, name), "x");
		const inDir = cli("manifest", NV, "nightly", dir);
		const out = join(dir, "elsewhere.json");
		const elsewhere = cli("manifest", NV, "nightly", dir, "--out", out);
		assert.deepEqual(
			[
				[inDir.status, inDir.stdout],
				[elsewhere.status, elsewhere.stdout],
				JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")).version,
				JSON.parse(readFileSync(out, "utf8")).artifacts.length,
			],
			[
				[0, "release-artifacts.json: 18 artifacts\n"],
				[0, "release-artifacts.json: 18 artifacts\n"],
				NV,
				18,
			],
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the CLI with no or unknown command exits 2 and prints its usage", () => {
	const none = cli();
	const unknown = cli("frobnicate");
	assert.deepEqual(
		[
			none.status,
			none.stderr.startsWith("usage: release-artifacts.mjs names"),
			unknown.status,
		],
		[2, true, 2],
	);
});
