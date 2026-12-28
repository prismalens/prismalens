// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { compareVersions, isReleaseVersion } from "prismalens/host/config";
import { rmSync, unlinkSync } from "prismalens/host/config/held-files";

// AppInfo.updaterCacheDirName for @prismalens/desktop, under electron-updater's getAppCacheDir().
const cacheName = "@prismalensdesktop-updater";
const receipt = "prismalens-download.json";

export function updaterCache(): string {
	const base =
		process.platform === "win32"
			? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
			: process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
	return join(base, cacheName);
}

function readRecord(path: string) {
	if (!lstatSync(path).isFile()) return null;
	const data: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (
		!data ||
		typeof data !== "object" ||
		!("fileName" in data) ||
		typeof data.fileName !== "string" ||
		!data.fileName ||
		!("sha512" in data) ||
		typeof data.sha512 !== "string" ||
		!data.sha512
	)
		return null;
	return {
		fileName: data.fileName,
		sha512: data.sha512,
		version: "version" in data ? data.version : null,
	};
}

function pendingInfo(cacheDir: string) {
	const pending = join(cacheDir, "pending");
	if (!lstatSync(cacheDir).isDirectory() || !lstatSync(pending).isDirectory())
		return null;
	return readRecord(join(pending, "update-info.json"));
}

// Full installers omit the version from update-info.json. Bind it to the downloaded file, not the feed.
export function rememberPendingUpdate(cacheDir: string, version: string): void {
	try {
		const info = pendingInfo(cacheDir);
		if (!info || !isReleaseVersion(version)) return;
		const path = join(cacheDir, "pending", receipt);
		if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
		writeFileSync(path, JSON.stringify({ ...info, version }), { flag: "wx" });
	} catch {
		// Missing evidence keeps the download; it never blocks installation.
	}
}

export function pruneInstalledUpdate(
	cacheDir: string,
	currentVersion: string,
): void {
	try {
		const info = pendingInfo(cacheDir);
		if (!info) return;
		const pending = join(cacheDir, "pending");
		const saved = readRecord(join(pending, receipt));
		if (
			saved?.fileName !== info.fileName ||
			saved.sha512 !== info.sha512 ||
			typeof saved.version !== "string"
		)
			return;
		const order = compareVersions(saved.version, currentVersion);
		if (order !== null && order <= 0) rmSync(pending, { recursive: true });
	} catch {
		// An unreadable cache or a locked installer must not block launch.
	}
}
