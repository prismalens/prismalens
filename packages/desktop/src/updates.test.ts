// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { pruneInstalledUpdate } from "./pending-update.js";
import { checkUpdate } from "./updates.js";

const release = vi.hoisted(() => ({
	nightly: "1.1.0-nightly.20261207.1",
	stable: "1.0.1",
	active: undefined as Promise<{ updateFile: string }> | undefined,
	cacheDir: undefined as string | undefined,
	finishDownload: Promise.resolve(),
	ready: "",
	installed: [] as string[],
	nightlyStarted: () => {},
	finishNightly: Promise.resolve(),
	checks: [] as string[],
	feedCalls: [] as unknown[],
	stableFails: false,
	available: true,
	waitForCheck: Promise.resolve(),
	installError: undefined as Error | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return {
		...fs,
		existsSync: (file: string) =>
			file.endsWith("app-update.yml") || fs.existsSync(file),
	};
});

vi.mock("electron-updater", async () => {
	const { EventEmitter } = await import("node:events");
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	class Updater extends EventEmitter {
		channel = "latest";
		version = "";
		autoDownload = true;
		feed: unknown;

		setFeedURL(value: unknown) {
			if ((value as { url?: string }).url === "not a URL") throw new Error("invalid URL");
			this.feed = value;
			release.feedCalls.push(value);
		}

		async checkForUpdates() {
			const channel = this.channel;
			release.checks.push(channel);
			await release.waitForCheck;
			if (channel === "latest" && release.stableFails)
				throw new Error("stable lookup unavailable");
			this.version = (this.feed as { url?: string } | undefined)?.url === "https://example.test/feed" ? "9.8.7" : channel === "nightly" ? release.nightly : release.stable;
			return {
				isUpdateAvailable: release.available,
				updateInfo: { version: this.version },
				downloadPromise: this.autoDownload ? this.downloadUpdate() : null,
			};
		}

		downloadUpdate() {
			if (release.active) return release.active;
			const version = this.version;
			const wait = version === release.nightly ? release.finishNightly : release.finishDownload;
			const fileName = `PrismaLens-${version}.exe`;
			const pending = join(release.cacheDir ?? "/fixture", "pending");
			// The cache holds its metadata before the download settles.
			if (release.cacheDir) {
				mkdirSync(pending, { recursive: true });
				writeFileSync(join(pending, fileName), "installer");
				writeFileSync(join(pending, "update-info.json"), JSON.stringify({ fileName, sha512: "fixture-sha512" }));
			}
			release.active = wait.then(() => {
				release.ready = version;
				release.active = undefined;
				return { updateFile: join(pending, fileName) };
			});
			if (version === release.nightly) release.nightlyStarted();
			return release.active;
		}

		quitAndInstall() {
			if (release.installError) {
				this.emit("error", release.installError);
				return;
			}
			release.installed.push(release.ready);
		}
	}
	return { AppImageUpdater: Updater, NsisUpdater: Updater, DebUpdater: Updater, autoUpdater: new Updater() };
});

it.skipIf(process.platform === "darwin")("reports an install error after the user restarts a downloaded update", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	const error = new Error("permission denied");
	release.installError = error;
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const offer = await checkUpdate(owner, "stable", true);
		if (offer.kind !== "found") throw new Error("Expected update offer");
		const download = await offer.update.download;
		if (!download) throw new Error("Expected downloaded update");
		const failed = vi.fn();
		download.restart(failed);
		expect(failed.mock.calls).toEqual([[error]]);
	} finally {
		release.installError = undefined;
		vi.unstubAllEnvs();
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("looks up only the selected nightly feed for a Scoop desktop install", async () => {
	release.checks = [];
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	try {
		expect(await checkUpdate("scoop", "nightly")).toMatchObject({
			kind: "found",
			update: { version: release.nightly },
		});
		expect(release.checks).toEqual(["nightly"]);
	} finally {
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("reports a failed stable lookup when nightly has no available update", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	release.stableFails = true;
	release.available = false;
	try {
		expect(await checkUpdate("native-dmg", "nightly")).toEqual({ kind: "failed" });
	} finally {
		release.stableFails = false;
		release.available = true;
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("queues interactive and read-only macOS checks on the shared updater", async () => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	release.checks = [];
	let finish = () => {};
	release.waitForCheck = new Promise<void>((resolve) => { finish = resolve; });
	const first = checkUpdate("native-dmg", "nightly", true);
	const second = checkUpdate("native-dmg", "stable");
	try {
		await Promise.resolve();
		expect(release.checks).toEqual(["latest"]);
	} finally {
		finish();
		await Promise.all([first, second]);
		release.waitForCheck = Promise.resolve();
		if (platform) Object.defineProperty(process, "platform", platform);
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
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


it("uses the trimmed generic feed override for update checks", async () => {
 const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
 Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
 vi.stubEnv("PRISMALENS_UPDATE_FEED", "  https://example.test/feed  ");
 vi.resetModules();
 release.feedCalls = [];
 try {
  const updates = await import("./updates.js");
  expect(updates.UPDATE_FEED).toBe("https://example.test/feed");
  expect(await updates.checkUpdate("scoop", "stable")).toMatchObject({ kind: "found", update: { version: "9.8.7" } });
  expect(release.feedCalls).toEqual([{ provider: "generic", url: "https://example.test/feed" }]);
 } finally {
  vi.unstubAllEnvs();
  vi.resetModules();
  if (resources) Object.defineProperty(process, "resourcesPath", resources);
  else Reflect.deleteProperty(process, "resourcesPath");
 }
});


it.skipIf(process.platform === "darwin")("records the pending version once a download succeeds, so launching that version prunes it", async () => {
	const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
	Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
	const root = mkdtempSync(join(tmpdir(), "pl-updates-"));
	const cacheDir = join(root, "@prismalensdesktop-updater");
	const pending = join(cacheDir, "pending");
	const receipt = join(pending, "prismalens-download.json");
	vi.stubEnv("LOCALAPPDATA", root);
	vi.stubEnv("XDG_CACHE_HOME", root);
	vi.stubEnv("APPIMAGE", "/fixture/PrismaLens.AppImage");
	let finish = () => {};
	release.cacheDir = cacheDir;
	release.finishDownload = new Promise<void>((resolve) => { finish = resolve; });
	try {
		const owner = process.platform === "win32" ? "native-nsis" : "native-appimage";
		const offer = await checkUpdate(owner, "stable", true);
		if (offer.kind !== "found") throw new Error("Expected update offer");
		pruneInstalledUpdate(cacheDir, release.stable);
		expect(statSync(pending).isDirectory()).toBe(true);
		expect(existsSync(receipt)).toBe(false);
		finish();
		if (!(await offer.update.download)) throw new Error("Expected downloaded update");
		expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual({
			fileName: `PrismaLens-${release.stable}.exe`,
			sha512: "fixture-sha512",
			version: release.stable,
		});
		pruneInstalledUpdate(cacheDir, "1.0.0");
		expect(statSync(pending).isDirectory()).toBe(true);
		pruneInstalledUpdate(cacheDir, release.stable);
		expect(existsSync(pending)).toBe(false);
	} finally {
		finish();
		release.cacheDir = undefined;
		release.finishDownload = Promise.resolve();
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
		if (resources) Object.defineProperty(process, "resourcesPath", resources);
		else Reflect.deleteProperty(process, "resourcesPath");
	}
});

it("returns failed when the feed override is invalid", async () => {
 const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
 Object.defineProperty(process, "resourcesPath", { configurable: true, value: "test-resources" });
 vi.stubEnv("PRISMALENS_UPDATE_FEED", "not a URL");
 vi.resetModules();
 const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
 try {
  const updates = await import("./updates.js");
  expect(await updates.checkUpdate("scoop", "stable")).toEqual({ kind: "failed" });
  expect(warn).toHaveBeenCalledExactlyOnceWith("Desktop update check failed", new Error("invalid URL"));
 } finally {
  warn.mockRestore();
  vi.unstubAllEnvs();
  vi.resetModules();
  if (resources) Object.defineProperty(process, "resourcesPath", resources);
  else Reflect.deleteProperty(process, "resourcesPath");
 }
});
