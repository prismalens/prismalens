#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tests the Homebrew formula and Scoop manifest in scripts/install/package-manifests.mjs.

import "../lib/test-temp.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	appCask,
	formula,
	parseSums,
	scoopAppManifest,
	scoopManifest,
} from "./package-manifests.mjs";

const SUMS = parseSums(
	[
		"aa  prismalens-1.2.3-darwin-arm64.tar.gz",
		"bb  prismalens-1.2.3-darwin-x64.tar.gz",
		"cc *prismalens-1.2.3-linux-arm64.tar.gz",
		"DD  prismalens-1.2.3-linux-x64.tar.gz",
		"ee  prismalens-1.2.3-win32-x64.zip",
	].join("\n"),
);
const BASE = "https://example.test/v1.2.3";

test("the formula pairs each platform's archive with its own hash", () => {
	const rb = formula({ version: "1.2.3", baseUrl: BASE, sums: SUMS });
	for (const [target, hash] of [
		["darwin-arm64", "aa"],
		["darwin-x64", "bb"],
		["linux-arm64", "cc"],
		["linux-x64", "dd"],
	]) {
		assert.match(
			rb,
			new RegExp(
				`url "${BASE}/prismalens-1\\.2\\.3-${target}\\.tar\\.gz"\\n\\s+sha256 "${hash}"`,
			),
		);
	}
	assert.match(rb, /on_macos do\n\s+on_arm do[\s\S]*darwin-arm64/);
	assert.match(
		rb,
		/bin\.install_symlink libexec\/"bin\/pl", libexec\/"bin\/prismalens"/,
	);
});

test("the Scoop manifest points at the Windows zip and its extract dir", () => {
	const manifest = JSON.parse(
		scoopManifest({ version: "1.2.3", baseUrl: BASE, sums: SUMS }),
	);
	assert.equal(manifest.version, "1.2.3");
	assert.deepEqual(manifest.architecture["64bit"], {
		url: `${BASE}/prismalens-1.2.3-win32-x64.zip`,
		hash: "ee",
		extract_dir: "prismalens-1.2.3-win32-x64",
	});
	assert.deepEqual(manifest.bin, [
		["bin\\pl.cmd", "pl"],
		["bin\\prismalens.cmd", "prismalens"],
	]);
});

test("a missing archive fails unless --allow-missing", () => {
	const partial = parseSums("aa  prismalens-1.2.3-darwin-arm64.tar.gz");
	assert.throws(
		() => formula({ version: "1.2.3", baseUrl: BASE, sums: partial }),
		/darwin-x64\.tar\.gz is not in SHA256SUMS/,
	);
	assert.throws(
		() => scoopManifest({ version: "1.2.3", baseUrl: BASE, sums: partial }),
		/win32-x64\.zip is not in SHA256SUMS/,
	);
	const rb = formula({
		version: "1.2.3",
		baseUrl: BASE,
		sums: partial,
		allowMissing: true,
	});
	assert.match(rb, /darwin-arm64/);
	assert.doesNotMatch(rb, /on_linux|darwin-x64/);
});

const APP_SUMS = parseSums(
	[
		"f7  PrismaLens-macOS-ARM64-unsigned.zip",
		"af  PrismaLens-Windows-X64-unsigned.zip",
	].join("\n"),
);

test("the app's cask is prismalens-app: the arm64 zip, its hash, the app inside, and the unsigned first open", () => {
	const rb = appCask({ version: "1.2.3", baseUrl: BASE, sums: APP_SUMS });
	assert.match(
		rb,
		/^cask "prismalens-app" do\n {2}version "1\.2\.3"\n {2}sha256 "f7"\n/,
	);
	assert.ok(
		rb
			.split("\n")
			.includes(`  url "${BASE}/PrismaLens-macOS-ARM64-unsigned.zip"`),
		rb,
	);
	assert.match(rb, /depends_on arch: :arm64/);
	assert.match(rb, /app "mac-arm64\/PrismaLens\.app"/);
	assert.match(rb, /Privacy & Security and click Open Anyway/);
	assert.throws(
		() => appCask({ version: "1.2.3", baseUrl: BASE, sums: SUMS }),
		/PrismaLens-macOS-ARM64-unsigned\.zip is not in SHA256SUMS/,
	);
});

test("the stable cask's zap unloads the server before trashing the home, profile, updater cache and agent", () => {
	const rb = appCask({ version: "1.2.3", baseUrl: BASE, sums: APP_SUMS });
	const stanzas = [
		...rb.matchAll(
			/^ *zap launchctl: "io\.prismalens\.server",\s*trash:\s*(\[[^\]]*\])/gm,
		),
	];
	assert.equal(stanzas.length, 1, rb);
	assert.deepEqual(
		[...stanzas[0][1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).sort(),
		[
			"~/.prismalens",
			"~/Library/Application Support/PrismaLens",
			"~/Library/Caches/@prismalensdesktop-updater",
			"~/Library/LaunchAgents/io.prismalens.server.plist",
		],
	);
});

test("the app's Scoop manifest extracts win-unpacked and adds a Start menu shortcut", () => {
	const manifest = JSON.parse(
		scoopAppManifest({ version: "1.2.3", baseUrl: BASE, sums: APP_SUMS }),
	);
	assert.equal(manifest.version, "1.2.3");
	assert.deepEqual(manifest.architecture["64bit"], {
		url: `${BASE}/PrismaLens-Windows-X64-unsigned.zip`,
		hash: "af",
		extract_dir: "win-unpacked",
	});
	assert.deepEqual(manifest.shortcuts, [["PrismaLens.exe", "PrismaLens"]]);
	assert.equal(manifest.bin, undefined);
	assert.equal(
		manifest.autoupdate.architecture["64bit"].url,
		"https://github.com/prismalens/prismalens/releases/download/v$version/PrismaLens-Windows-X64-unsigned.zip",
	);
	assert.throws(
		() => scoopAppManifest({ version: "1.2.3", baseUrl: BASE, sums: SUMS }),
		/PrismaLens-Windows-X64-unsigned\.zip is not in SHA256SUMS/,
	);
});

test("nightly packages use independent names, pinned assets and a prerelease-only Scoop feed", () => {
	const version = "1.2.3-nightly.20261207.1";
	const baseUrl = `https://example.test/v${version}`;
	const sums = parseSums(
		[
			`bb  prismalens-${version}-linux-x64.tar.gz`,
			`ee  prismalens-${version}-win32-x64.zip`,
			"f7  PrismaLens-macOS-ARM64-unsigned.zip",
			"af  PrismaLens-Windows-X64-unsigned.zip",
		].join("\n"),
	);
	const input = { version, baseUrl, sums, allowMissing: true };
	const brew = formula(input);
	const cask = appCask(input);
	const cli = JSON.parse(scoopManifest(input));
	const app = JSON.parse(scoopAppManifest(input));
	assert.match(brew, /^class PrismalensNightly < Formula/);
	assert.ok(
		brew.includes(
			`url "${baseUrl}/prismalens-${version}-linux-x64.tar.gz"\n      sha256 "bb"`,
		),
		brew,
	);
	assert.ok(cask.startsWith('cask "prismalens-app@nightly" do\n'), cask);
	assert.ok(cask.includes('sha256 "f7"'), cask);
	assert.ok(
		cask.includes(
			'app "mac-arm64/PrismaLens.app", target: "PrismaLens Nightly.app"',
		),
		cask,
	);
	assert.deepEqual(cli.architecture["64bit"], {
		url: `${baseUrl}/prismalens-${version}-win32-x64.zip`,
		hash: "ee",
		extract_dir: "pl",
	});
	assert.deepEqual(app.architecture["64bit"], {
		url: `${baseUrl}/PrismaLens-Windows-X64-unsigned.zip`,
		hash: "af",
		extract_dir: "win-unpacked",
	});
	assert.deepEqual(app.shortcuts, [["PrismaLens.exe", "PrismaLens Nightly"]]);
	assert.deepEqual([cli.checkver, app.checkver], [cli.checkver, cli.checkver]);
	assert.equal(
		cli.checkver.jsonpath,
		"$[?(@.prerelease==true && @.draft==false)].tag_name",
	);
	const regex = new RegExp(cli.checkver.regex);
	assert.equal(regex.exec(`v${version}`)?.[1], version);
	assert.equal(regex.exec("v1.2.3"), null);
	assert.deepEqual(
		[cli.autoupdate.hash.url, app.autoupdate.hash.url],
		[
			"https://github.com/prismalens/prismalens/releases/download/v$version/SHA256SUMS",
			"https://github.com/prismalens/prismalens/releases/download/v$version/SHA256SUMS",
		],
	);
	assert.equal(cli.autoupdate.architecture["64bit"].extract_dir, "pl");
});
