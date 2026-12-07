// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type AppOwner,
	installOwnerEntry,
	type UpdateChannel,
} from "@prismalens/config";
import {
	AppImageUpdater,
	autoUpdater,
	DebUpdater,
	NsisUpdater,
} from "electron-updater";

const github = {
	provider: "github",
	owner: "prismalens",
	repo: "prismalens",
} as const;

export interface DownloadedUpdate {
	restart: () => void;
	setInstallOnQuit: (enabled: boolean) => void;
}

export type Update = {
	version: string;
	channel: UpdateChannel;
	url: string;
	download?: Promise<DownloadedUpdate | null>;
};

export type UpdateCheck =
	| { kind: "found"; update: Update }
	| { kind: "none" }
	| { kind: "failed" };

let checkTail: Promise<unknown> = Promise.resolve();
let nativeUpdater: NsisUpdater | AppImageUpdater | undefined;
export function checkUpdate(
	owner: AppOwner,
	channel: UpdateChannel,
	download = false,
): Promise<UpdateCheck> {
	const pending = checkTail.then(() => check(owner, channel, download));
	checkTail = pending.catch(() => undefined);
	return pending;
}

async function check(
	owner: AppOwner,
	channel: UpdateChannel,
	download: boolean,
): Promise<UpdateCheck> {
	const target = installOwnerEntry(owner).selfUpdate;
	const configured = existsSync(join(process.resourcesPath, "app-update.yml"));
	const canInstall =
		configured &&
		((target === "nsis" && process.platform === "win32") ||
			(target === "appimage" &&
				process.platform === "linux" &&
				!!process.env.APPIMAGE));
	if (canInstall)
		nativeUpdater ??=
			process.platform === "linux" ? new AppImageUpdater() : new NsisUpdater();
	const updater =
		(canInstall && nativeUpdater) ||
		(process.platform === "linux"
			? new DebUpdater()
			: process.platform === "darwin"
				? autoUpdater
				: new NsisUpdater());
	if (!configured) updater.setFeedURL(github);
	updater.autoDownload = canInstall && download;
	updater.autoRunAppAfterInstall = false;
	if (updater.channel !== (channel === "nightly" ? "nightly" : "latest"))
		updater.autoInstallEvent = "manual";
	updater.crossOriginHeaders = () => [];
	updater.disableDifferentialDownload = updater instanceof NsisUpdater;
	updater.allowPrerelease = channel === "nightly";
	updater.channel = channel === "nightly" ? "nightly" : "latest";
	// Workspaces may have migrated beyond the older stable build.
	updater.allowDowngrade = false;
	try {
		const result = await updater.checkForUpdates();
		if (!result) return { kind: "failed" };
		const { version } = result.updateInfo;
		if (!result.isUpdateAvailable) return { kind: "none" };
		return {
			kind: "found",
			update: {
				version,
				channel,
				url: `https://github.com/${github.owner}/${github.repo}/releases/tag/v${version}`,
				...(result.downloadPromise && {
					download: result.downloadPromise
						.then(() => ({
							restart: () =>
								updater.quitAndInstall({
									isSilent: true,
									isForceRunAfter: true,
								}),
							setInstallOnQuit: (enabled: boolean) => {
								updater.autoInstallEvent = enabled ? "onQuit" : "manual";
							},
						}))
						.catch(() => null),
				}),
			},
		};
	} catch (error) {
		console.warn("Desktop update check failed", error);
		return { kind: "failed" };
	}
}
