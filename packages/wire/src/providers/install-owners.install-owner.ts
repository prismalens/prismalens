// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { defineInstallOwner } from "./install-owner.ts";

const installScript = (
	platform: NodeJS.Platform,
	version?: string,
	channel?: "stable" | "nightly",
) =>
	channel === "nightly" && !version
		? "pl upgrade --channel nightly"
		: platform === "win32"
			? `& ([scriptblock]::Create((irm https://prismalens.io/install.ps1)))${version ? ` -Version ${version}` : ""}`
			: `curl -fsSL https://prismalens.io/install.sh | sh${version ? ` -s -- --version ${version}` : ""}`;

/** Runs `command` with leave to install an older version, which the installer and npm's launcher refuse without it. */
const allowOlder = (platform: NodeJS.Platform, command: string) =>
	platform === "win32"
		? `$env:PRISMALENS_ALLOW_DOWNGRADE = '1'; ${command}`
		: `PRISMALENS_ALLOW_DOWNGRADE=1 ${command}`;

const olderByScript = (platform: NodeJS.Platform, version: string) =>
	platform === "win32"
		? allowOlder(platform, installScript(platform, version))
		: `curl -fsSL https://prismalens.io/install.sh | ${allowOlder(platform, `sh -s -- --version ${version}`)}`;

export const npm = defineInstallOwner({
	kind: "installOwner",
	id: "npm",
	label: "npm",
	distributed: true,
	admission: {
		os: ["linux", "darwin", "win32"],
		artifacts: ["cli-linux-x64", "cli-darwin-arm64", "cli-win32-x64"],
		jobs: ["npm"],
	},
	cli: (_platform, version, channel) =>
		channel === "nightly"
			? `pl upgrade --channel nightly${version ? ` --version ${version}` : ""}`
			: `npm install -g prismalens@${version ?? "latest"}`,
	// npm alone leaves the launcher's pointer on the newer version, and the older one then refuses to start.
	goBack: (platform, version) =>
		allowOlder(platform, `pl upgrade --version ${version}`),
});

export const installer = defineInstallOwner({
	kind: "installOwner",
	id: "installer",
	label: "the install script",
	distributed: true,
	admission: {
		os: ["linux", "darwin", "win32"],
		artifacts: [
			"cli-linux-x64",
			"cli-linux-arm64",
			"cli-darwin-arm64",
			"cli-darwin-x64",
			"cli-win32-x64",
			"install-sh",
			"install-ps1",
			// The app zips the install scripts fetch when they install the desktop app.
			"zip-linux-x64",
			"zip-darwin-arm64",
			"zip-win32-x64",
		],
	},
	cli: installScript,
	desktop: installScript,
	goBack: olderByScript,
});

const brewPackages = {
	stable: { cli: "prismalens", desktop: "prismalens-app" },
	nightly: { cli: "prismalens-nightly", desktop: "prismalens-app@nightly" },
};

export const homebrew = defineInstallOwner({
	kind: "installOwner",
	id: "homebrew",
	label: "Homebrew",
	distributed: true,
	admission: {
		os: ["darwin"],
		jobs: ["package-managers", "nightly-package-managers"],
	},
	packages: brewPackages,
	cli: (_platform, _version, channel = "stable") =>
		`brew upgrade ${brewPackages[channel].cli}`,
	desktop: (_platform, _version, channel = "stable") =>
		`brew upgrade --cask ${brewPackages[channel].desktop}`,
	// Homebrew installs only its newest version.
	goBack: (platform, version, { channel, surface }) =>
		`brew uninstall ${surface === "desktop" ? "--cask " : ""}${brewPackages[channel][surface]} && ${olderByScript(platform, version)}`,
});

const scoopPackages = {
	stable: { cli: "prismalens", desktop: "prismalens-app" },
	nightly: { cli: "prismalens-nightly", desktop: "prismalens-app-nightly" },
};

export const scoop = defineInstallOwner({
	kind: "installOwner",
	id: "scoop",
	label: "Scoop",
	distributed: true,
	admission: {
		os: ["win32"],
		jobs: ["package-managers", "nightly-package-managers"],
	},
	packages: scoopPackages,
	cli: (_platform, version, channel = "stable") =>
		version
			? `scoop install ${scoopPackages[channel].cli}@${version}`
			: `scoop update ${scoopPackages[channel].cli}`,
	desktop: (_platform, _version, channel = "stable") =>
		`scoop update ${scoopPackages[channel].desktop}`,
	// Scoop keeps the version it replaced; the reset starts it again when the install finds it there.
	goBack: (_platform, version, { channel, surface }) => {
		const app = `${scoopPackages[channel][surface]}@${version}`;
		return `scoop install ${app}; scoop reset ${app}`;
	},
});

export const nsis = defineInstallOwner({
	kind: "installOwner",
	id: "native-nsis",
	label: "Windows desktop installer",
	distributed: true,
	admission: { os: ["win32"], artifacts: ["nsis-win-x64"] },
	desktop: "Download the desktop installer",
	stamp: "nsis",
	format: "exe",
	selfUpdate: "nsis",
});

export const dmg = defineInstallOwner({
	kind: "installOwner",
	id: "native-dmg",
	label: "macOS disk image",
	distributed: true,
	admission: { os: ["darwin"], artifacts: ["dmg-mac-arm64"] },
	desktop: "Download the desktop installer",
	stamp: "dmg",
	format: "dmg",
});

export const deb = defineInstallOwner({
	kind: "installOwner",
	id: "native-deb",
	label: "Linux Debian package",
	distributed: true,
	admission: { os: ["linux"], artifacts: ["deb-linux-amd64"] },
	desktop: "Download the desktop installer",
	stamp: "deb",
	format: "deb",
});

export const appImage = defineInstallOwner({
	kind: "installOwner",
	id: "native-appimage",
	label: "Linux AppImage",
	distributed: true,
	admission: { os: ["linux"], artifacts: ["appimage-linux-x64"] },
	desktop: "Download the AppImage",
	stamp: "appimage",
	format: "AppImage",
	selfUpdate: "appimage",
});

export const portable = defineInstallOwner({
	kind: "installOwner",
	id: "portable",
	label: "portable ZIP",
	distributed: true,
	admission: {
		os: ["linux", "darwin", "win32"],
		artifacts: ["zip-linux-x64", "zip-darwin-arm64", "zip-win32-x64"],
	},
	desktop: "Download and unpack the portable ZIP",
});

export const dev = defineInstallOwner({
	kind: "installOwner",
	id: "dev",
	label: "development checkout",
	distributed: false,
	desktop: null,
	nightly:
		"Update and rebuild your source checkout to get a newer development build.",
});

export const unknown = defineInstallOwner({
	kind: "installOwner",
	id: "unknown",
	label: "unknown desktop install",
	distributed: false,
	desktop: "Download the desktop app",
	nightly:
		"PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
});
