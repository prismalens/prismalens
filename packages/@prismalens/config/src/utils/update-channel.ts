// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Which release channel an install follows (#1024): stable (the default) or
 * nightly. Kept in the workspace, beside the update cache, because `pl upgrade`
 * runs without the API and About writes it from the API.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type InstallChannel, installChannel } from "./install-channel.js";
import { isNewer, isNightlyVersion } from "./version-order.js";

export const UPDATE_CHANNELS = ["stable", "nightly"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

const CHANNEL_FILE = "update-channel.json";

export function isUpdateChannel(value: unknown): value is UpdateChannel {
	return value === "stable" || value === "nightly";
}

/** `PRISMALENS_UPDATE_CHANNEL` when valid, else the workspace's choice, else stable. */
export function readUpdateChannel(
	workspaceDir: string,
	env: NodeJS.ProcessEnv = process.env,
): UpdateChannel {
	const fromEnv = env.PRISMALENS_UPDATE_CHANNEL?.trim().toLowerCase();
	if (isUpdateChannel(fromEnv)) return fromEnv;
	try {
		const raw = JSON.parse(
			readFileSync(join(workspaceDir, CHANNEL_FILE), "utf8"),
		) as { channel?: unknown };
		return isUpdateChannel(raw?.channel) ? raw.channel : "stable";
	} catch {
		return "stable";
	}
}

/**
 * Creates the workspace when absent: `pl upgrade` can run before the first `pl up`.
 * Throws when the file can't be written: a setting the user chose must not be lost silently.
 */
export function writeUpdateChannel(
	workspaceDir: string,
	channel: UpdateChannel,
): void {
	mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
	writeFileSync(
		join(workspaceDir, CHANNEL_FILE),
		`${JSON.stringify({ channel })}\n`,
		{ mode: 0o600 },
	);
}

/**
 * Who changes this copy's version (#1239). A CLI is owned by how it was installed; a backend the
 * desktop app spawns (`installChannel` electron) is owned by the app, whose shell resolves its owner
 * from the build stamp and passes it as `PRISMALENS_APP_OWNER`.
 */
export const APP_OWNERS = [
	"native-nsis",
	"native-dmg",
	"native-deb",
	"installer",
	"homebrew",
	"scoop",
	"unknown",
] as const;
export type AppOwner = (typeof APP_OWNERS)[number];
export type UpdateOwner = Exclude<InstallChannel, "electron"> | AppOwner;

export const NIGHTLY_BLOCKS = ["no_nightly_package", "unknown_owner"] as const;
export type NightlyBlock = (typeof NIGHTLY_BLOCKS)[number];

export function isAppOwner(value: unknown): value is AppOwner {
	return APP_OWNERS.includes(value as AppOwner);
}

/** The owner the desktop shell passed its backend, or `unknown` when it passed none it knows. */
export function appOwnerOf(env: NodeJS.ProcessEnv = process.env): AppOwner {
	return isAppOwner(env.PRISMALENS_APP_OWNER)
		? env.PRISMALENS_APP_OWNER
		: "unknown";
}

export function updateOwner(
	env: NodeJS.ProcessEnv = process.env,
	execPath: string = process.execPath,
): UpdateOwner {
	const channel = installChannel(env, execPath);
	return channel === "electron" ? appOwnerOf(env) : channel;
}

// The install scripts and their app zips follow stable only until the scripts read the nightly channel (#1239 (b)).
const NO_SCRIPT_NIGHTLY =
	"The install script follows stable only for now. To follow nightly, install PrismaLens with npm (npm install -g prismalens) or the desktop app's installer.";

/** The one table of which owners can follow nightly, and what to say when one can't. */
const NIGHTLY: Record<
	UpdateOwner,
	{ block: NightlyBlock; text: string } | null
> = {
	npm: null,
	"native-nsis": null,
	"native-dmg": null,
	"native-deb": null,
	installer: { block: "no_nightly_package", text: NO_SCRIPT_NIGHTLY },
	homebrew: {
		block: "no_nightly_package",
		text: "Homebrew carries stable releases only, so this copy follows stable. brew upgrade updates it.",
	},
	scoop: {
		block: "no_nightly_package",
		text: "Scoop carries stable releases only, so this copy follows stable. scoop update updates it.",
	},
	unknown: {
		block: "unknown_owner",
		text: "PrismaLens can't tell how this copy was installed, so it follows stable. To follow nightly, install the .exe, .dmg or .deb installer from the release page.",
	},
};

/** Why `owner` can't follow nightly, or null when it can. */
export function nightlyBlockedBy(owner: UpdateOwner): NightlyBlock | null {
	return NIGHTLY[owner]?.block ?? null;
}

/** What to tell the user when `owner` can't follow nightly, or null when it can. */
export function nightlyBlockedText(owner: UpdateOwner): string | null {
	return NIGHTLY[owner]?.text ?? null;
}

/**
 * What to say when a nightly install is set to stable and no stable release is
 * newer yet, or null when there is nothing to explain. A nightly may have
 * migrated the workspace past the older stable, so the install waits.
 */
export function leavingNightlyNote(
	current: string,
	latestStable: string | null,
): string | null {
	if (!isNightlyVersion(current)) return null;
	if (latestStable && isNewer(latestStable, current)) return null;
	const next = current.slice(0, current.indexOf("-"));
	return `You're on nightly ${current}${latestStable ? ` and stable ${latestStable} is older` : ""}. A nightly may have migrated your workspace past an older release, so this install stays on ${current} and moves to stable when ${next} or later ships.`;
}

/** The channel an update check follows: the saved one, except nightly on a copy that can't take it. */
export function effectiveUpdateChannel(
	workspaceDir: string,
	owner: UpdateOwner,
	env: NodeJS.ProcessEnv = process.env,
): UpdateChannel {
	const saved = readUpdateChannel(workspaceDir, env);
	return saved === "nightly" && nightlyBlockedBy(owner) ? "stable" : saved;
}

/** True when `version` is a nightly build (`0.5.6-nightly.20261111.1`), whatever channel is saved. */
export function isNightlyBuild(version: string): boolean {
	return isNightlyVersion(version);
}
