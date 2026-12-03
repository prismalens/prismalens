// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How this copy of PrismaLens was installed (#717). Homebrew, Scoop and the
 * installer all run the same standalone archive, so they are told apart by where
 * the bundled node lives; the launchers declare the rest.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import type { AppOwner } from "./update-channel.js";

export const INSTALL_CHANNELS = [
	"npm",
	"installer",
	"homebrew",
	"scoop",
	"electron",
] as const;
export type InstallChannel = (typeof INSTALL_CHANNELS)[number];

export function installChannel(
	env: NodeJS.ProcessEnv = process.env,
	execPath: string = process.execPath,
): InstallChannel {
	if (env.PRISMALENS_RUN_MODE === "electron") return "electron";
	if (execPath.includes("/Cellar/prismalens/")) return "homebrew";
	if (/[\\/]scoop[\\/]apps[\\/]prismalens[\\/]/i.test(execPath)) return "scoop";
	if (env.PRISMALENS_INSTALL === "standalone") return "installer";
	return "npm";
}

const RELEASES_URL = "https://github.com/prismalens/prismalens/releases";

/** The command a user runs to upgrade this channel, optionally to `version`; npm alone follows nightly. */
export function upgradeCommand(
	channel: InstallChannel,
	platform: NodeJS.Platform = process.platform,
	version?: string,
	updateChannel: "stable" | "nightly" = "stable",
): string {
	switch (channel) {
		case "installer":
			return platform === "win32"
				? `& ([scriptblock]::Create((irm https://prismalens.io/install.ps1)))${version ? ` -Version ${version}` : ""}`
				: `curl -fsSL https://prismalens.io/install.sh | sh${version ? ` -s -- --version ${version}` : ""}`;
		case "homebrew":
			return "brew upgrade prismalens";
		case "scoop":
			return version
				? `scoop install prismalens@${version}`
				: "scoop update prismalens";
		case "electron":
			return `download the desktop app from ${RELEASES_URL}/${version ? `tag/v${version}` : "latest"}`;
		default:
			// npm carries stable launchers only; a nightly is a switch inside the app (#717).
			return updateChannel === "nightly"
				? `pl upgrade --channel nightly${version ? ` --version ${version}` : ""}`
				: `npm install -g prismalens@${version ?? "latest"}`;
	}
}

/** How the desktop app owned by `owner` upgrades, optionally to `version`; a download until it updates itself (#697). */
export function appUpgradeCommand(
	owner: AppOwner,
	platform: NodeJS.Platform = process.platform,
	version?: string,
): string {
	switch (owner) {
		case "installer":
			return upgradeCommand("installer", platform, version);
		case "homebrew":
			return "brew upgrade --cask prismalens-app";
		case "scoop":
			return "scoop update prismalens-app";
		default:
			return upgradeCommand("electron", platform, version);
	}
}

/** The command that removes this channel's install; the workspace is never touched. */
export function uninstallCommand(
	channel: InstallChannel,
	platform: NodeJS.Platform = process.platform,
): string {
	switch (channel) {
		case "installer":
			return platform === "win32"
				? "& ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Uninstall"
				: "curl -fsSL https://prismalens.io/install.sh | sh -s -- --uninstall";
		case "homebrew":
			return "brew uninstall prismalens";
		case "scoop":
			return "scoop uninstall prismalens";
		case "electron":
			return "quit PrismaLens and delete the app";
		default:
			return "npm uninstall -g prismalens";
	}
}

/** Where the installer keeps its runtimes and receipt; `PRISMALENS_HOME` moves it, as it moves the installer. */
export function installerDataDir(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	if (env.PRISMALENS_HOME) return env.PRISMALENS_HOME;
	if (platform === "win32") {
		return join(
			env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
			"prismalens",
		);
	}
	return join(
		env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
		"prismalens",
	);
}
