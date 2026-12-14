#!/usr/bin/env node

// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Writes the Homebrew formula and Scoop manifest for a release's standalone
// archives, hashes taken from its SHA256SUMS (#717), and beside them the desktop
// app's own packages: a cask and a Scoop app manifest, each ecosystem's place for a GUI.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const REPO = "prismalens/prismalens";
const DESCRIPTION =
	"Investigates a firing alert with your coding agent and returns ordered evidence";
const UNIX_TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
const WINDOWS_TARGET = "win32-x64";
/** build-desktop-app.yml's zips; each holds one folder, electron-builder's unpacked app. */
export const MAC_APP_ZIP = "PrismaLens-macOS-ARM64-unsigned.zip";
export const WINDOWS_APP_ZIP = "PrismaLens-Windows-X64-unsigned.zip";
const APP_DESCRIPTION =
	"Desktop app for PrismaLens: investigates a firing alert with your coding agent";
const isNightly = (version) => version.includes("-nightly.");
const cliName = (version) =>
	isNightly(version) ? "prismalens-nightly" : "prismalens";
const caskName = (version) =>
	isNightly(version) ? "prismalens-app@nightly" : "prismalens-app";
const scoopAppName = (version) =>
	isNightly(version) ? "prismalens-app-nightly" : "prismalens-app";
/** Where the nightly's manifests live in the tap and the bucket; the nightly prune spares the tags they name. */
const SOME_NIGHTLY = "0.0.0-nightly.0.0";
export const NIGHTLY_MANIFESTS = [
	{ repo: "homebrew-tap", path: `Formula/${cliName(SOME_NIGHTLY)}.rb` },
	{ repo: "homebrew-tap", path: `Casks/${caskName(SOME_NIGHTLY)}.rb` },
	{ repo: "scoop-bucket", path: `bucket/${cliName(SOME_NIGHTLY)}.json` },
	{ repo: "scoop-bucket", path: `bucket/${scoopAppName(SOME_NIGHTLY)}.json` },
];
const releases = `https://github.com/${REPO}/releases/download`;
const checkver = (version) =>
	isNightly(version)
		? {
				url: `https://api.github.com/repos/${REPO}/releases?per_page=30`,
				jsonpath: "$[?(@.prerelease==true && @.draft==false)].tag_name",
				regex: "v(\\d+\\.\\d+\\.\\d+-nightly\\.\\d+\\.\\d+)",
			}
		: { github: `https://github.com/${REPO}` };

// Keep Scoop's nightly extraction path inside the Windows archive budget.
export const archiveRoot = (version, target) =>
	target === WINDOWS_TARGET && isNightly(version)
		? "pl"
		: `prismalens-${version}-${target}`;

export function archiveName(version, target) {
	const ext = target.startsWith("win32") ? "zip" : "tar.gz";
	return `prismalens-${version}-${target}.${ext}`;
}

/** `sha256sum` output: `<hash>  <name>` or `<hash> *<name>` per line. */
export function parseSums(text) {
	const sums = new Map();
	for (const line of text.split(/\r?\n/)) {
		const match = /^([0-9a-fA-F]+)\s+\*?(.+)$/.exec(line.trim());
		if (match) sums.set(match[2], match[1].toLowerCase());
	}
	return sums;
}

function hashFor(sums, version, target, allowMissing) {
	const name = archiveName(version, target);
	const hash = sums.get(name);
	if (!hash && !allowMissing) throw new Error(`${name} is not in SHA256SUMS`);
	return hash;
}

export function formula({ version, baseUrl, sums, allowMissing = false }) {
	const block = (target) => {
		const hash = hashFor(sums, version, target, allowMissing);
		if (!hash) return null;
		return [
			`      url "${baseUrl}/${archiveName(version, target)}"`,
			`      sha256 "${hash}"`,
		].join("\n");
	};
	const osBlock = (os) => {
		const arm = block(`${os}-arm64`);
		const intel = block(`${os}-x64`);
		if (!arm && !intel) return null;
		const parts = [];
		if (arm) parts.push(`    on_arm do\n${arm}\n    end`);
		if (intel) parts.push(`    on_intel do\n${intel}\n    end`);
		return `  on_${os === "darwin" ? "macos" : "linux"} do\n${parts.join("\n")}\n  end`;
	};
	const platforms = ["darwin", "linux"].map(osBlock).filter(Boolean);
	return `class ${isNightly(version) ? "PrismalensNightly" : "Prismalens"} < Formula
  desc "${DESCRIPTION}"
  homepage "https://prismalens.io"
  version "${version}"
  license "Apache-2.0"

${platforms.join("\n\n")}

  def install
    libexec.install Dir["*"]
    bin.install_symlink libexec/"bin/pl", libexec/"bin/prismalens"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/pl --version")
  end
end
`;
}

export function scoopManifest({
	version,
	baseUrl,
	sums,
	allowMissing = false,
}) {
	const hash = hashFor(sums, version, WINDOWS_TARGET, allowMissing);
	return `${JSON.stringify(
		{
			version,
			description: DESCRIPTION,
			homepage: "https://prismalens.io",
			license: "Apache-2.0",
			architecture: {
				"64bit": {
					url: `${baseUrl}/${archiveName(version, WINDOWS_TARGET)}`,
					hash,
					extract_dir: archiveRoot(version, WINDOWS_TARGET),
				},
			},
			bin: [
				["bin\\pl.cmd", "pl"],
				["bin\\prismalens.cmd", "prismalens"],
			],
			checkver: checkver(version),
			autoupdate: {
				architecture: {
					"64bit": {
						url: `${releases}/v$version/prismalens-$version-${WINDOWS_TARGET}.zip`,
						extract_dir: isNightly(version)
							? archiveRoot(version, WINDOWS_TARGET)
							: archiveRoot("$version", WINDOWS_TARGET),
					},
				},
				hash: { url: `${releases}/v$version/SHA256SUMS` },
			},
		},
		null,
		2,
	)}\n`;
}

/** `prismalens-app`: Homebrew's `-app` suffix for a cask whose name a formula already has. */
export function appCask({ version, baseUrl, sums }) {
	const hash = sums.get(MAC_APP_ZIP);
	if (!hash) throw new Error(`${MAC_APP_ZIP} is not in SHA256SUMS`);
	const nightly = isNightly(version);
	return `cask "${caskName(version)}" do
  version "${version}"
  sha256 "${hash}"

  url "${baseUrl}/${MAC_APP_ZIP}"
  name "${nightly ? "PrismaLens Nightly" : "PrismaLens"}"
  desc "${APP_DESCRIPTION}"
  homepage "https://prismalens.io"

  depends_on arch: :arm64

  app "mac-arm64/PrismaLens.app"${nightly ? ', target: "PrismaLens Nightly.app"' : ""}
${
	nightly
		? ""
		: `
  zap launchctl: "io.prismalens.server",
      trash:     [
        "~/.prismalens",
        "~/Library/Application Support/PrismaLens",
        "~/Library/Caches/@prismalensdesktop-updater",
        "~/Library/LaunchAgents/io.prismalens.server.plist",
      ]
`
}

  caveats <<~EOS
    PrismaLens isn't notarized yet, so macOS blocks its first open.
    Open System Settings > Privacy & Security and click Open Anyway.
    A Mac whose administrator turned that override off can't open it; use pl up in a browser.
    The pl command is a separate formula: brew install prismalens/tap/${cliName(version)}
  EOS
end
`;
}

/** `prismalens-app`: the app's own manifest, with Scoop's Start menu shortcut. */
export function scoopAppManifest({ version, baseUrl, sums }) {
	const hash = sums.get(WINDOWS_APP_ZIP);
	if (!hash) throw new Error(`${WINDOWS_APP_ZIP} is not in SHA256SUMS`);
	const nightly = isNightly(version);
	return `${JSON.stringify(
		{
			version,
			description: APP_DESCRIPTION,
			homepage: "https://prismalens.io",
			license: "Apache-2.0",
			notes: `PrismaLens isn't code-signed yet. If Windows SmartScreen stops it, choose More info, then Run anyway. Smart App Control, where it is on, blocks unsigned apps with no override, so the PrismaLens app can't open there until it is signed (#697). The pl command is a separate manifest: scoop install prismalens/${cliName(version)}`,
			architecture: {
				"64bit": {
					url: `${baseUrl}/${WINDOWS_APP_ZIP}`,
					hash,
					extract_dir: "win-unpacked",
				},
			},
			shortcuts: [
				["PrismaLens.exe", nightly ? "PrismaLens Nightly" : "PrismaLens"],
			],
			checkver: checkver(version),
			autoupdate: {
				architecture: {
					"64bit": {
						url: `${releases}/v$version/${WINDOWS_APP_ZIP}`,
						extract_dir: "win-unpacked",
					},
				},
				hash: { url: `${releases}/v$version/SHA256SUMS` },
			},
		},
		null,
		2,
	)}\n`;
}

function main() {
	const { values } = parseArgs({
		options: {
			version: { type: "string" },
			sums: { type: "string" },
			out: { type: "string" },
			"base-url": { type: "string" },
			"allow-missing": { type: "boolean", default: false },
		},
	});
	if (!values.version || !values.sums || !values.out) {
		throw new Error(
			"usage: package-manifests.mjs --version <v> --sums <SHA256SUMS> --out <dir> [--base-url <url>] [--allow-missing]",
		);
	}
	const version = values.version.replace(/^v/, "");
	const input = {
		version,
		baseUrl:
			values["base-url"] ??
			`https://github.com/${REPO}/releases/download/v${version}`,
		sums: parseSums(readFileSync(values.sums, "utf8")),
		allowMissing: values["allow-missing"],
	};
	const present = [...UNIX_TARGETS, WINDOWS_TARGET].filter((t) =>
		input.sums.has(archiveName(version, t)),
	);
	mkdirSync(join(values.out, "Formula"), { recursive: true });
	mkdirSync(join(values.out, "bucket"), { recursive: true });
	if (!input.allowMissing || present.some((t) => UNIX_TARGETS.includes(t))) {
		writeFileSync(
			join(values.out, "Formula", `${cliName(version)}.rb`),
			formula(input),
		);
	}
	if (!input.allowMissing || present.includes(WINDOWS_TARGET)) {
		writeFileSync(
			join(values.out, "bucket", `${cliName(version)}.json`),
			scoopManifest(input),
		);
	}
	// The app's packages follow its zips: a build of the CLI alone has none.
	if (input.sums.has(MAC_APP_ZIP)) {
		mkdirSync(join(values.out, "Casks"), { recursive: true });
		writeFileSync(
			join(values.out, "Casks", `${caskName(version)}.rb`),
			appCask(input),
		);
	}
	if (input.sums.has(WINDOWS_APP_ZIP)) {
		writeFileSync(
			join(values.out, "bucket", `${scoopAppName(version)}.json`),
			scoopAppManifest(input),
		);
	}
	console.log(
		`==> manifests for ${version} (${present.join(", ")}) in ${values.out}`,
	);
}

if (process.argv[1]?.endsWith("package-manifests.mjs")) main();
