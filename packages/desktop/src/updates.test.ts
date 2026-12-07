// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { expect, it, vi } from "vitest";
import { checkUpdate } from "./updates.js";

const release = vi.hoisted(() => ({
	nightly: "1.1.0-nightly.20261207.1",
	stable: "1.0.1",
	active: undefined as Promise<string[]> | undefined,
	ready: "",
	installed: [] as string[],
	nightlyStarted: () => {},
	finishNightly: Promise.resolve(),
}));

vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	existsSync: (file: string) => file.endsWith("app-update.yml"),
}));

vi.mock("electron-updater", () => {
	class Updater {
		channel = "latest";
		version = "";
		autoDownload = true;

		async checkForUpdates() {
			this.version = this.channel === "nightly" ? release.nightly : release.stable;
			return {
				isUpdateAvailable: true,
				updateInfo: { version: this.version },
				downloadPromise: this.autoDownload ? this.downloadUpdate() : null,
			};
		}

		downloadUpdate() {
			if (release.active) return release.active;
			const version = this.version;
			const wait = version === release.nightly ? release.finishNightly : Promise.resolve();
			release.active = wait.then(() => {
				release.ready = version;
				release.active = undefined;
				return [version];
			});
			if (version === release.nightly) release.nightlyStarted();
			return release.active;
		}

		quitAndInstall() {
			release.installed.push(release.ready);
		}
	}
	return { AppImageUpdater: Updater, NsisUpdater: Updater, DebUpdater: Updater, autoUpdater: new Updater() };
});

it.skipIf(process.platform === "darwin")("installs the stable artifact when Stable is requested during a nightly download", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	let finish = () => {};
	release.finishNightly = new Promise<void>((resolve) => { finish = resolve; });
	const started = new Promise<void>((resolve) => { release.nightlyStarted = resolve; });
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const nightly = checkUpdate(owner, "nightly", true);
		await started;
		const stable = checkUpdate(owner, "stable", true);
		// Read-only discovery is independent of the in-flight native download.
		expect(await checkUpdate(owner, "stable")).toMatchObject({
			kind: "found",
			update: { version: release.stable },
		});
		finish();
		const [first, next] = await Promise.all([nightly, stable]);
		if (first.kind !== "found" || next.kind !== "found")
			throw new Error("Expected offers for both channels");
		expect(first.update.version).toBe(release.nightly);
		expect(next.update.version).toBe(release.stable);
		const stale = await first.update.download;
		const current = await next.update.download;
		if (!stale || !current) throw new Error("Expected downloads for both channels");
		stale.restart();
		current.restart();
		expect(release.installed).toEqual([release.stable]);
	} finally {
		finish();
		vi.unstubAllEnvs();
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});
