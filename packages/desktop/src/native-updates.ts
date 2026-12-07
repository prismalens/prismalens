// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type AppOwner,
	installOwnerEntry,
	type UpdateChannel,
} from "@prismalens/config";
import { AppImageUpdater, NsisUpdater } from "electron-updater";
import { releaseUrl, type UpdateCheck } from "./updates.js";

export function nativeUpdateChecker(owner: AppOwner, resources: string) {
	const target = installOwnerEntry(owner).selfUpdate;
	if (!target || !existsSync(join(resources, "app-update.yml"))) return null;
	if (target === "nsis" && process.platform === "win32")
		return checkWith(() => new NsisUpdater());
	if (
		target === "appimage" &&
		process.platform === "linux" &&
		process.env.APPIMAGE
	)
		return checkWith(() => new AppImageUpdater());
	return null;
}

function checkWith(create: () => NsisUpdater | AppImageUpdater) {
	return async (channel: UpdateChannel): Promise<UpdateCheck> => {
		const updater = create();
		updater.autoDownload = false;
		updater.autoInstallEvent = "manual";
		updater.crossOriginHeaders = () => [];
		updater.disableDifferentialDownload = updater instanceof NsisUpdater;
		updater.allowPrerelease = channel === "nightly";
		updater.channel = channel === "nightly" ? "nightly" : "latest";
		// Workspace migrations can preclude returning to an older stable build.
		updater.allowDowngrade = false;
		try {
			const result = await updater.checkForUpdates();
			if (!result) return { kind: "failed" };
			if (!result.isUpdateAvailable) return { kind: "none" };
			const { version } = result.updateInfo;
			return {
				kind: "found",
				update: {
					version,
					channel,
					url: releaseUrl(version),
					downloadAndInstall: async (stillSelected) => {
						await updater.downloadUpdate();
						if (stillSelected())
							updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
					},
				},
			};
		} catch (error) {
			console.warn("Native update check failed", error);
			return { kind: "failed" };
		}
	};
}
