// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * How this copy of PrismaLens was installed (#717). Homebrew, Scoop and the
 * installer all run the same standalone archive, so they are told apart by where
 * the bundled node lives; the launchers declare the rest.
 */

import {
	type InstallOwnerSpec,
	installOwners,
} from "@prismalens/wire/providers";
import { homePaths } from "./home-paths.js";
import type { AppOwner, UpdateChannel } from "./update-channel.js";
import { isNightlyVersion } from "./version-order.js";

type OwnerEntry = (typeof installOwners)[number];
export type UpdateOwner = OwnerEntry["id"];

export const APP_OWNERS = installOwners.flatMap((entry) =>
	"desktop" in entry ? [entry.id] : [],
);
export function isUpdateOwner(value: unknown): value is UpdateOwner {
	return installOwners.some((entry) => entry.id === value);
}

export function installOwnerEntry(owner: UpdateOwner): InstallOwnerSpec {
	const entry = installOwners.find((entry) => entry.id === owner);
	if (!entry) throw new Error(`Install owner "${owner}" is not registered`);
	return entry;
}

export function stampedAppOwner(stamp: string): AppOwner | undefined {
	const entry = installOwners.find(
		(entry) => "stamp" in entry && entry.stamp === stamp,
	);
	return entry && "desktop" in entry ? entry.id : undefined;
}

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
	if (env.PRISMALENS_INSTALL === "npm" || env.PRISMALENS_LAUNCHER) return "npm";
	if (installedManagerPackage("homebrew", execPath)) return "homebrew";
	if (installedManagerPackage("scoop", execPath)) return "scoop";
	if (env.PRISMALENS_INSTALL === "standalone") return "installer";
	return "npm";
}

const RELEASES_URL = "https://github.com/prismalens/prismalens/releases";

export type UpdateAction =
	| { kind: "command"; command: string }
	| { kind: "download"; label: string; url: string }
	| { kind: "source"; label: string };

export function managerPackage(
	owner: UpdateOwner,
	channel: UpdateChannel,
	surface: "cli" | "desktop" = "cli",
): string | undefined {
	return installOwnerEntry(owner).packages?.[channel][surface];
}

/** Identifies the installed package independently of the selected update channel. */
export function installedManagerPackage(
	manager: "homebrew" | "scoop",
	execPath: string,
	surface: "cli" | "desktop" = "cli",
): { root: string; channel: UpdateChannel } | undefined {
	const location =
		manager === "homebrew"
			? /^(.*)\/Cellar\/([^/]+)\//.exec(execPath)
			: /^(.*[\\/]apps)[\\/]([^\\/]+)[\\/](?:current|\d+\.\d+\.\d+[^\\/]*)[\\/]/i.exec(
					execPath,
				);
	if (!location) return undefined;
	const packageName =
		manager === "scoop" ? location[2].toLowerCase() : location[2];
	for (const channel of ["stable", "nightly"] as const)
		if (packageName === managerPackage(manager, channel, surface))
			return { root: location[1], channel };
}

export function managerSwitchCommand(
	owner: UpdateOwner,
	current: UpdateChannel,
	target: UpdateChannel,
	surface: "cli" | "desktop" = "cli",
): string | undefined {
	if (current === target) return undefined;
	const from = managerPackage(owner, current, surface);
	const to = managerPackage(owner, target, surface);
	if (!from || !to) return undefined;
	if (owner === "homebrew")
		return surface === "desktop"
			? `brew install --cask prismalens/tap/${to}`
			: `brew install --skip-link prismalens/tap/${to} && brew unlink ${from} && brew link ${to}`;
	const prepare = `if ((scoop list '^${to}$').Name -contains '${to}') { scoop update ${to} } else { scoop install prismalens/${to} }`;
	return surface === "desktop"
		? prepare
		: `${prepare}; if ($LASTEXITCODE -eq 0) { scoop reset ${to} }`;
}

/** The action for the install itself, independent of which CLI is on PATH. */
export function updateActionFor(
	channel: InstallChannel,
	owner: UpdateOwner,
	platform: NodeJS.Platform = process.platform,
	version?: string,
	updateChannel: UpdateChannel = "stable",
	installedVersion?: string,
): UpdateAction {
	const entry = installOwnerEntry(owner);
	const targetChannel =
		version && entry.packages
			? isNightlyVersion(version)
				? "nightly"
				: "stable"
			: updateChannel;
	if (installedVersion) {
		const installed = isNightlyVersion(installedVersion) ? "nightly" : "stable";
		const command = managerSwitchCommand(
			owner,
			installed,
			targetChannel,
			channel === "electron" ? "desktop" : "cli",
		);
		if (command) return { kind: "command", command };
	}
	const action = channel === "electron" ? entry.desktop : entry.cli;
	if (typeof action === "function")
		return {
			kind: "command",
			command: action(platform, version, targetChannel),
		};
	if (typeof action === "string")
		return {
			kind: "download",
			label:
				owner === "native-deb" && version
					? `Download prismalens-app_${version}_amd64-unsigned.deb, quit PrismaLens and open the file in your software installer`
					: action,
			url: `${RELEASES_URL}/${version ? `tag/v${version}` : "latest"}`,
		};
	return {
		kind: "source",
		label: entry.nightly ?? "Update your source checkout.",
	};
}

export function updateActionText(action: UpdateAction): string {
	if (action.kind === "command") return `Run ${action.command} in a terminal.`;
	if (action.kind === "download") return `${action.label}.`;
	return action.label;
}

export function upgradeCommand(
	channel: InstallChannel,
	platform: NodeJS.Platform = process.platform,
	version?: string,
	updateChannel: UpdateChannel = "stable",
	installedVersion?: string,
): string {
	const action = updateActionFor(
		channel,
		channel === "electron" ? "unknown" : channel,
		platform,
		version,
		updateChannel,
		installedVersion,
	);
	return action.kind === "command" ? action.command : legacyActionText(action);
}

function legacyActionText(
	action: Exclude<UpdateAction, { kind: "command" }>,
): string {
	return action.kind === "download"
		? `${action.label.toLowerCase()} from ${action.url}`
		: action.label;
}

export function appUpgradeCommand(
	owner: AppOwner,
	platform: NodeJS.Platform = process.platform,
	version?: string,
	updateChannel: UpdateChannel = "stable",
	installedVersion?: string,
): string {
	const action = updateActionFor(
		"electron",
		owner,
		platform,
		version,
		updateChannel,
		installedVersion,
	);
	return action.kind === "command" ? action.command : legacyActionText(action);
}

/** How a person puts `version` back over the newer `installed` one; null in a source checkout. */
export function goBackAction(
	owner: UpdateOwner,
	surface: "cli" | "desktop",
	version: string,
	installed: string,
	platform: NodeJS.Platform = process.platform,
): Exclude<UpdateAction, { kind: "source" }> | null {
	const { goBack } = installOwnerEntry(owner);
	if (goBack)
		return {
			kind: "command",
			command: goBack(platform, version, {
				channel: isNightlyVersion(installed) ? "nightly" : "stable",
				surface,
			}),
		};
	const action = updateActionFor(
		surface === "desktop" ? "electron" : "npm",
		owner,
		platform,
		version,
	);
	return action.kind === "source" ? null : action;
}

/** The command that removes this channel's install; the workspace is never touched. */
export function uninstallCommand(
	channel: InstallChannel,
	platform: NodeJS.Platform = process.platform,
	execPath: string = process.execPath,
): string {
	switch (channel) {
		case "installer":
			return platform === "win32"
				? "& ([scriptblock]::Create((irm https://prismalens.io/install.ps1))) -Uninstall"
				: "curl -fsSL https://prismalens.io/install.sh | sh -s -- --uninstall";
		case "homebrew":
			return `brew uninstall ${managerPackage(channel, installedManagerPackage(channel, execPath)?.channel ?? "stable")}`;
		case "scoop":
			return `scoop uninstall ${managerPackage(channel, installedManagerPackage(channel, execPath)?.channel ?? "stable")}`;
		case "electron":
			return "quit PrismaLens and delete the app";
		default:
			return "npm uninstall -g prismalens";
	}
}

/** Where the installer keeps its runtimes and receipt: `I`, which PRISMALENS_INSTALL_DIR moves. */
export function installerDataDir(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	return homePaths(env, platform).installDir;
}
