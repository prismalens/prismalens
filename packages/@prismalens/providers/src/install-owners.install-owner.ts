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

export const npm = defineInstallOwner({
	kind: "installOwner",
	id: "npm",
	label: "npm",
	cli: (_platform, version, channel) =>
		channel === "nightly"
			? `pl upgrade --channel nightly${version ? ` --version ${version}` : ""}`
			: `npm install -g prismalens@${version ?? "latest"}`,
});

export const installer = defineInstallOwner({
	kind: "installOwner",
	id: "installer",
	label: "the install script",
	cli: installScript,
	desktop: installScript,
});

const brewPackages = {
	stable: { cli: "prismalens", desktop: "prismalens-app" },
	nightly: { cli: "prismalens-nightly", desktop: "prismalens-app@nightly" },
};

export const homebrew = defineInstallOwner({
	kind: "installOwner",
	id: "homebrew",
	label: "Homebrew",
	packages: brewPackages,
	cli: (_platform, _version, channel = "stable") =>
		`brew upgrade ${brewPackages[channel].cli}`,
	desktop: (_platform, _version, channel = "stable") =>
		`brew upgrade --cask ${brewPackages[channel].desktop}`,
});

const scoopPackages = {
	stable: { cli: "prismalens", desktop: "prismalens-app" },
	nightly: { cli: "prismalens-nightly", desktop: "prismalens-app-nightly" },
};

export const scoop = defineInstallOwner({
	kind: "installOwner",
	id: "scoop",
	label: "Scoop",
	packages: scoopPackages,
	cli: (_platform, version, channel = "stable") =>
		version
			? `scoop install ${scoopPackages[channel].cli}@${version}`
			: `scoop update ${scoopPackages[channel].cli}`,
	desktop: (_platform, _version, channel = "stable") =>
		`scoop update ${scoopPackages[channel].desktop}`,
});

export const nsis = defineInstallOwner({
	kind: "installOwner",
	id: "native-nsis",
	label: "Windows desktop installer",
	desktop: "Download the desktop installer",
	stamp: "nsis",
	format: "exe",
	selfUpdate: "nsis",
});

export const dmg = defineInstallOwner({
	kind: "installOwner",
	id: "native-dmg",
	label: "macOS disk image",
	desktop: "Download the desktop installer",
	stamp: "dmg",
	format: "dmg",
});

export const deb = defineInstallOwner({
	kind: "installOwner",
	id: "native-deb",
	label: "Linux Debian package",
	desktop: "Download the desktop installer",
	stamp: "deb",
	format: "deb",
});

export const appImage = defineInstallOwner({
	kind: "installOwner",
	id: "native-appimage",
	label: "Linux AppImage",
	desktop: "Download the AppImage",
	stamp: "appimage",
	format: "AppImage",
	selfUpdate: "appimage",
});

export const portable = defineInstallOwner({
	kind: "installOwner",
	id: "portable",
	label: "portable ZIP",
	desktop: "Download and unpack the portable ZIP",
});

export const dev = defineInstallOwner({
	kind: "installOwner",
	id: "dev",
	label: "development checkout",
	desktop: null,
	nightly:
		"Update and rebuild your source checkout to get a newer development build.",
});

export const unknown = defineInstallOwner({
	kind: "installOwner",
	id: "unknown",
	label: "unknown desktop install",
	desktop: "Download the desktop app",
	nightly:
		"PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
});
