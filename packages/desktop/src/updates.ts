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

export type Update = {
	version: string;
	channel: UpdateChannel;
	url: string;
	downloadAndInstall?: (stillSelected: () => boolean) => Promise<void>;
};

export type UpdateCheck =
	| { kind: "found"; update: Update }
	| { kind: "none" }
	| { kind: "failed" };

let checkTail: Promise<unknown> = Promise.resolve();
export function checkUpdate(
	owner: AppOwner,
	channel: UpdateChannel,
): Promise<UpdateCheck> {
	const pending = checkTail.then(() => check(owner, channel));
	checkTail = pending.catch(() => undefined);
	return pending;
}

async function check(
	owner: AppOwner,
	channel: UpdateChannel,
): Promise<UpdateCheck> {
	const target = installOwnerEntry(owner).selfUpdate;
	const configured = existsSync(join(process.resourcesPath, "app-update.yml"));
	const canInstall =
		configured &&
		((target === "nsis" && process.platform === "win32") ||
			(target === "appimage" &&
				process.platform === "linux" &&
				!!process.env.APPIMAGE));
	const updater =
		process.platform === "linux"
			? canInstall
				? new AppImageUpdater()
				: new DebUpdater()
			: process.platform === "darwin"
				? autoUpdater
				: new NsisUpdater();
	if (!configured) updater.setFeedURL(github);
	updater.autoDownload = false;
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
				...(canInstall && {
					downloadAndInstall: async (stillSelected: () => boolean) => {
						await updater.downloadUpdate();
						if (stillSelected())
							updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
					},
				}),
			},
		};
	} catch (error) {
		console.warn("Desktop update check failed", error);
		return { kind: "failed" };
	}
}
