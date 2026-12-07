// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import type { InstallOwnerSpec } from "./install-owner.ts";

const installScript = (platform: NodeJS.Platform, version?: string) =>
	platform === "win32"
		? `& ([scriptblock]::Create((irm https://prismalens.io/install.ps1)))${version ? ` -Version ${version}` : ""}`
		: `curl -fsSL https://prismalens.io/install.sh | sh${version ? ` -s -- --version ${version}` : ""}`;

export const npm = {
	kind: "installOwner",
	id: "npm",
	label: "npm",
	cli: (_platform, version, channel) =>
		channel === "nightly"
			? `pl upgrade --channel nightly${version ? ` --version ${version}` : ""}`
			: `npm install -g prismalens@${version ?? "latest"}`,
} as const satisfies InstallOwnerSpec;

export const installer = {
	kind: "installOwner",
	id: "installer",
	label: "the install script",
	cli: installScript,
	desktop: installScript,
	nightly:
		"The install script follows stable only for now. To follow nightly, install PrismaLens with npm (npm install -g prismalens) or the desktop app's installer.",
} as const satisfies InstallOwnerSpec;

export const homebrew = {
	kind: "installOwner",
	id: "homebrew",
	label: "Homebrew",
	cli: () => "brew upgrade prismalens",
	desktop: () => "brew upgrade --cask prismalens-app",
	nightly:
		"Homebrew carries stable releases only, so this copy follows stable. brew upgrade updates it.",
} as const satisfies InstallOwnerSpec;

export const scoop = {
	kind: "installOwner",
	id: "scoop",
	label: "Scoop",
	cli: (_platform, version) =>
		version ? `scoop install prismalens@${version}` : "scoop update prismalens",
	desktop: () => "scoop update prismalens-app",
	nightly:
		"Scoop carries stable releases only, so this copy follows stable. scoop update updates it.",
} as const satisfies InstallOwnerSpec;

export const nsis = {
	kind: "installOwner",
	id: "native-nsis",
	label: "Windows desktop installer",
	desktop: "Download the desktop installer",
	stamp: "nsis",
	format: "exe",
} as const satisfies InstallOwnerSpec;

export const dmg = {
	kind: "installOwner",
	id: "native-dmg",
	label: "macOS disk image",
	desktop: "Download the desktop installer",
	stamp: "dmg",
	format: "dmg",
} as const satisfies InstallOwnerSpec;

export const deb = {
	kind: "installOwner",
	id: "native-deb",
	label: "Linux Debian package",
	desktop: "Download the desktop installer",
	stamp: "deb",
	format: "deb",
} as const satisfies InstallOwnerSpec;

export const portable = {
	kind: "installOwner",
	id: "portable",
	label: "portable ZIP",
	desktop: "Download and unpack the portable ZIP",
} as const satisfies InstallOwnerSpec;

export const dev = {
	kind: "installOwner",
	id: "dev",
	label: "development checkout",
	desktop: null,
	nightly:
		"Update and rebuild your source checkout to get a newer development build.",
} as const satisfies InstallOwnerSpec;

export const unknown = {
	kind: "installOwner",
	id: "unknown",
	label: "unknown desktop install",
	desktop: "Download the desktop app",
	nightly:
		"PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
} as const satisfies InstallOwnerSpec;
