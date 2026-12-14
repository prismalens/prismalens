// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app, session } from "electron";
import { autoUpdater } from "electron-updater";
import { diskImage, downloadDmg } from "./dmg-update.js";

// Only the alpha macOS fixture needs a backport: its original entry opened a release page.
const read = (file) => readFileSync(file, "utf8");
const control = read(join(process.resourcesPath, "update-smoke-control.txt"));
const { log, expected } = JSON.parse(read(control));
const report = (entry) => appendFileSync(log, `${entry}\n`);
app
	.whenReady()
	.then(async () => {
		const { kind } = JSON.parse(
			read(join(process.resourcesPath, "app-owner.json")),
		);
		report(`running ${app.getVersion()} (native-${kind})`);
		autoUpdater.autoDownload = false;
		autoUpdater.crossOriginHeaders = () => [];
		autoUpdater.channel = "nightly";
		autoUpdater.allowPrerelease = true;
		const result = await autoUpdater.checkForUpdates();
		if (!result?.isUpdateAvailable || result.updateInfo.version !== expected)
			throw new Error("Missing nightly update");
		const image = diskImage(
			result.updateInfo,
			process.env.PRISMALENS_UPDATE_FEED,
		);
		if (!image) throw new Error("Missing disk image");
		report(`offered ${expected} on nightly`);
		const file = await downloadDmg(image, dirname(control), session);
		app.once("quit", () => report(`verified ${file}`));
		app.quit();
	})
	.catch((error) => {
		report(`Error: ${error}`);
		app.exit(1);
	});
