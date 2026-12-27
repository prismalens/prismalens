// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type UpdateInfo,
	verifyManifestSignatures,
} from "builder-util-runtime";
import electronUpdater from "electron-updater";
import {
	type AppOwner,
	installOwnerEntry,
	isNewer,
	type UpdateChannel,
} from "prismalens/host/config";
import { parse } from "yaml";
import { type DiskImage, diskImage } from "./dmg-update.js";
import { rememberPendingUpdate, updaterCache } from "./pending-update.js";

const { AppImageUpdater, DebUpdater, NsisUpdater } = electronUpdater;

const github = {
	provider: "github",
	owner: "prismalens",
	repo: "prismalens",
} as const;

/** Read once at start: a generic feed in place of the baked one; manifests still verify against app-update.yml's key. */
export const UPDATE_FEED = process.env.PRISMALENS_UPDATE_FEED?.trim() || null;

export interface DownloadedUpdate {
	restart: (onFailure?: (error: Error) => void) => void;
	setInstallOnQuit: (enabled: boolean) => void;
}

export type Update = {
	version: string;
	channel: UpdateChannel;
	url: string;
	dmg?: DiskImage;
	download?: Promise<DownloadedUpdate | null>;
};

export type UpdateCheck =
	| { kind: "found"; update: Update }
	| { kind: "none" }
	| { kind: "failed"; reason?: string };

function signatureError(info: UpdateInfo, config: string): string | null {
	if (!info.signature && !info.signatures?.length)
		return "Missing update signature.";
	try {
		const { updateManifestPublicKeys } = parse(readFileSync(config, "utf8"));
		if (
			Array.isArray(updateManifestPublicKeys) &&
			verifyManifestSignatures(info, updateManifestPublicKeys).ok
		)
			return null;
	} catch (error) {
		console.warn("Could not verify update metadata", error);
	}
	return "Invalid update signature.";
}

let checkTail: Promise<unknown> = Promise.resolve();
let installTail: Promise<unknown> = Promise.resolve();
let nativeUpdater:
	| electronUpdater.NsisUpdater
	| electronUpdater.AppImageUpdater
	| undefined;
let downloadGeneration = 0;
export function checkUpdate(
	owner: AppOwner,
	channel: UpdateChannel,
	download = false,
): Promise<UpdateCheck> {
	const useInstallQueue = download && process.platform !== "darwin";
	const pending = (useInstallQueue ? installTail : checkTail).then(() =>
		check(owner, channel, download),
	);
	const settled = pending.then(
		(result) => (result.kind === "found" ? result.update.download : undefined),
		() => undefined,
	);
	if (useInstallQueue) installTail = settled;
	else checkTail = settled;
	return pending;
}

export function nativeInstallAvailable(owner: AppOwner): boolean {
	const target = installOwnerEntry(owner).selfUpdate;
	return (
		existsSync(join(process.resourcesPath, "app-update.yml")) &&
		((target === "nsis" && process.platform === "win32") ||
			(target === "appimage" &&
				process.platform === "linux" &&
				!!process.env.APPIMAGE))
	);
}

async function check(
	owner: AppOwner,
	channel: UpdateChannel,
	download: boolean,
): Promise<UpdateCheck> {
	const entry = installOwnerEntry(owner);
	const config = join(process.resourcesPath, "app-update.yml");
	const configured = existsSync(config);
	const canInstall = nativeInstallAvailable(owner);
	if (canInstall && download)
		nativeUpdater ??=
			process.platform === "linux" ? new AppImageUpdater() : new NsisUpdater();
	const updater =
		(canInstall && download && nativeUpdater) ||
		(canInstall && process.platform === "linux"
			? new AppImageUpdater()
			: process.platform === "linux"
				? new DebUpdater()
				: process.platform === "darwin"
					? electronUpdater.autoUpdater
					: new NsisUpdater());
	updater.autoDownload = false;
	updater.autoRunAppAfterInstall = false;
	updater.disableDifferentialDownload = updater instanceof NsisUpdater;
	const discover = (selected: UpdateChannel) => {
		updater.allowPrerelease = selected === "nightly";
		updater.channel = selected === "nightly" ? "nightly" : "latest";
		// Workspaces may have migrated beyond the older stable build.
		updater.allowDowngrade = false;
		return updater.checkForUpdates();
	};
	try {
		// Inside the try: an invalid PRISMALENS_UPDATE_FEED throws here and must read as a failed check.
		if (UPDATE_FEED)
			updater.setFeedURL({ provider: "generic", url: UPDATE_FEED });
		else if (!configured) updater.setFeedURL(github);
		let stableFailed = false;
		const stable =
			channel === "nightly" && !entry.packages?.nightly.desktop
				? await discover("stable").catch((error: unknown) => {
						stableFailed = true;
						console.warn("Stable desktop update check failed", error);
						return null;
					})
				: null;
		let result = await discover(channel).catch((error: unknown) => {
			if (stable?.isUpdateAvailable) return null;
			throw error;
		});
		if (
			stable?.isUpdateAvailable &&
			(!result?.isUpdateAvailable ||
				isNewer(stable.updateInfo.version, result.updateInfo.version))
		) {
			result = canInstall && download ? await discover("stable") : stable;
		}
		if (!result || (stableFailed && !result.isUpdateAvailable))
			return { kind: "failed" };
		const { version } = result.updateInfo;
		if (!result.isUpdateAvailable) return { kind: "none" };
		if (canInstall || owner === "native-dmg") {
			const reason = signatureError(result.updateInfo, config);
			if (reason) return { kind: "failed", reason };
		}
		const dmg =
			owner === "native-dmg" ? diskImage(result.updateInfo, UPDATE_FEED) : null;
		if (owner === "native-dmg" && !dmg)
			return {
				kind: "failed",
				reason: "No matching disk image in the signed update.",
			};
		const generation = canInstall && download ? ++downloadGeneration : null;
		// v6 registers its quit handler synchronously after update-downloaded, then checks the flag again at quit.
		const registerQuit = () => {
			updater.autoInstallOnAppQuit = true;
		};
		if (generation !== null) {
			updater.autoInstallOnAppQuit = false;
			updater.once("update-downloaded", registerQuit);
		}
		return {
			kind: "found",
			update: {
				version,
				channel,
				...(dmg && { dmg }),
				url: `https://github.com/${github.owner}/${github.repo}/releases/tag/v${version}`,
				...(generation !== null && {
					download: updater
						.downloadUpdate()
						.finally(() => {
							updater.removeListener("update-downloaded", registerQuit);
							updater.autoInstallOnAppQuit = false;
						})
						.then(([updateFile]) => {
							const cache = updaterCache();
							if (dirname(updateFile) === join(cache, "pending"))
								rememberPendingUpdate(cache, version);
							let restarting = false;
							return {
								restart: (onFailure?: (error: Error) => void) => {
									if (generation !== downloadGeneration || restarting) return;
									restarting = true;
									const failed = (error: Error) => {
										restarting = false;
										if (generation === downloadGeneration) onFailure?.(error);
									};
									updater.once("error", failed);
									updater.quitAndInstall(true, true);
								},
								setInstallOnQuit: (enabled: boolean) => {
									if (generation === downloadGeneration)
										updater.autoInstallOnAppQuit = enabled;
								},
							};
						})
						.catch(() => null),
				}),
			},
		};
	} catch (error) {
		console.warn("Desktop update check failed", error);
		return { kind: "failed" };
	}
}
